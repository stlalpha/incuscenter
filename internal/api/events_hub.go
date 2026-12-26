package api

import (
	"context"
	"encoding/json"
	"log"
	"sync"
	"time"

	"incuscenter/internal/collector"
	"incuscenter/internal/incus"
)

// eventsHub maintains one auto-reconnecting upstream Incus /1.0/events WebSocket
// per enabled live host and fans events out to all connected browser SSE clients.
type eventsHub struct {
	col *collector.Manager

	mu       sync.Mutex
	subs     map[chan []byte]struct{}
	watchers map[string]context.CancelFunc
	started  bool
	rootCtx  context.Context
	rootStop context.CancelFunc
}

func newEventsHub(col *collector.Manager) *eventsHub {
	return &eventsHub{
		col:      col,
		subs:     make(map[chan []byte]struct{}),
		watchers: make(map[string]context.CancelFunc),
	}
}

func (h *eventsHub) ensureStarted() {
	h.mu.Lock()
	if h.started {
		h.mu.Unlock()
		return
	}
	h.started = true
	h.rootCtx, h.rootStop = context.WithCancel(context.Background())
	h.mu.Unlock()

	go h.reconcileLoop(h.rootCtx)
}

func (h *eventsHub) subscribe() (chan []byte, func()) {
	h.ensureStarted()
	ch := make(chan []byte, 64)
	h.mu.Lock()
	h.subs[ch] = struct{}{}
	h.mu.Unlock()
	return ch, func() {
		h.mu.Lock()
		delete(h.subs, ch)
		h.mu.Unlock()
	}
}

func (h *eventsHub) broadcast(payload []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.subs {
		select {
		case ch <- payload:
		default:
			// Drop slow client frames rather than blocking the hub.
		}
	}
}

func (h *eventsHub) reconcileLoop(ctx context.Context) {
	h.reconcileHosts(ctx)
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			h.reconcileHosts(ctx)
		}
	}
}

func (h *eventsHub) reconcileHosts(ctx context.Context) {
	hosts, err := h.col.ListHosts(ctx)
	if err != nil {
		return
	}
	active := map[string]incus.HostRecord{}
	for _, host := range hosts {
		if host.Enabled && host.TransportType != incus.TransportDemo {
			active[host.ID] = host
		}
	}

	h.mu.Lock()
	for id, cancel := range h.watchers {
		if _, ok := active[id]; !ok {
			cancel()
			delete(h.watchers, id)
		}
	}
	for id, host := range active {
		if _, ok := h.watchers[id]; !ok {
			wCtx, cancel := context.WithCancel(ctx)
			h.watchers[id] = cancel
			go h.watchHost(wCtx, host.ID, host.Name)
		}
	}
	h.mu.Unlock()
}

func (h *eventsHub) watchHost(ctx context.Context, hostID, hostName string) {
	backoff := 2 * time.Second
	const maxBackoff = 30 * time.Second

	for {
		if ctx.Err() != nil {
			return
		}
		conn, _, err := h.col.GetConnector(ctx, hostID)
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < maxBackoff {
				backoff = min(backoff*2, maxBackoff)
			}
			continue
		}
		hc, ok := conn.(*incus.HTTPConnector)
		if !ok {
			return
		}
		ws, err := hc.SubscribeEvents(ctx)
		if err != nil {
			log.Printf("events-hub: subscribe %s (%s) failed: %v", hostName, hostID, err)
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < maxBackoff {
				backoff = min(backoff*2, maxBackoff)
			}
			continue
		}
		backoff = 2 * time.Second

		stopReader := make(chan struct{})
		go func() {
			select {
			case <-ctx.Done():
				_ = ws.Close()
			case <-stopReader:
			}
		}()

		for {
			_, raw, rErr := ws.ReadMessage()
			if rErr != nil {
				break
			}
			var ev map[string]any
			if json.Unmarshal(raw, &ev) == nil {
				ev["host_id"] = hostID
				ev["host_name"] = hostName
				if b, mErr := json.Marshal(ev); mErr == nil {
					h.broadcast(b)
				}
			}
		}
		close(stopReader)
		_ = ws.Close()

		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
	}
}
