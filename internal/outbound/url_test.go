package outbound

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestCheckBlocksMetadataAndLoopbackByDefault(t *testing.T) {
	t.Setenv("INCUSCENTER_ALLOW_LOOPBACK_OUTBOUND", "")
	blocked := []string{
		"http://169.254.169.254/latest/meta-data",
		"http://169.254.1.1/",
		"http://[fe80::1]/",
		"http://metadata.google.internal/",
		"http://100.100.100.200/",
		"http://0.0.0.0/",
		"http://127.0.0.1:8080/hook",
		"http://[::1]:8080/hook",
		"http://[::ffff:127.0.0.1]:8080/hook",
		"http://[::ffff:169.254.169.254]/latest/meta-data",
		"http://localhost:8080/hook",
	}
	for _, raw := range blocked {
		if err := Check(raw); err == nil {
			t.Errorf("expected block for %s", raw)
		}
	}
	allowed := []string{
		"http://10.1.0.5/hook",
		"https://192.168.1.20/hook",
	}
	for _, raw := range allowed {
		if err := Check(raw); err != nil {
			t.Errorf("expected allow for %s: %v", raw, err)
		}
	}
}

func TestSafeDialContextBlocksLoopbackEvenWhenServerListens(t *testing.T) {
	t.Setenv("INCUSCENTER_ALLOW_LOOPBACK_OUTBOUND", "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	client := NewSafeClient(2 * time.Second)
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, srv.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client.Do(req)
	if err == nil {
		_ = resp.Body.Close()
		t.Fatalf("expected SafeDialContext to block loopback request to %s", srv.URL)
	}
}
