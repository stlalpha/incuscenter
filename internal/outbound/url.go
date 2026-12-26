// Package outbound rejects control-plane HTTP calls to loopback, link-local,
// multicast, unspecified, and cloud-metadata addresses, and provides an atomic
// DialContext that validates resolved IPs at dial time to prevent DNS-rebinding TOCTOU.
package outbound

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

func allowLoopback() bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("INCUSCENTER_ALLOW_LOOPBACK_OUTBOUND")))
	return v == "1" || v == "true" || v == "yes"
}

// Check reports whether raw may be dialed by the control plane.
// It blocks loopback (unless INCUSCENTER_ALLOW_LOOPBACK_OUTBOUND=true),
// link-local unicast/multicast (169.254.0.0/16, fe80::/10), unspecified (0.0.0.0, ::),
// multicast, and well-known cloud metadata endpoints.
func Check(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return fmt.Errorf("outbound URL must be http or https")
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if err := checkHostname(host); err != nil {
		return fmt.Errorf("outbound URL %q: %w", raw, err)
	}
	ips, err := resolve(context.Background(), host)
	if err != nil {
		return fmt.Errorf("outbound URL host %q: %w", host, err)
	}
	if len(ips) == 0 {
		return fmt.Errorf("outbound URL host %q resolved to no addresses", host)
	}
	for _, ip := range ips {
		if blocked(ip) {
			return fmt.Errorf("outbound URL %q resolves to blocked address %s", raw, ip)
		}
	}
	return nil
}

func checkHostname(host string) error {
	h := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	switch h {
	case "metadata.google.internal", "metadata.goog":
		return fmt.Errorf("is a cloud metadata endpoint")
	case "localhost", "localhost.localdomain":
		if !allowLoopback() {
			return fmt.Errorf("loopback host %q is blocked", host)
		}
	}
	if strings.HasSuffix(h, ".localhost") && !allowLoopback() {
		return fmt.Errorf("loopback host %q is blocked", host)
	}
	return nil
}

func resolve(ctx context.Context, host string) ([]net.IP, error) {
	if ip := net.ParseIP(host); ip != nil {
		return []net.IP{ip}, nil
	}
	addrs, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, err
	}
	ips := make([]net.IP, 0, len(addrs))
	for _, a := range addrs {
		ips = append(ips, a.IP)
	}
	return ips, nil
}

// BlockedIP reports whether ip is disallowed for control-plane outbound requests.
func BlockedIP(ip net.IP) bool {
	return blocked(ip)
}

func blocked(ip net.IP) bool {
	if ip == nil {
		return true
	}
	// Normalize IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1, ::ffff:169.254.169.254)
	if v4 := ip.To4(); v4 != nil {
		ip = v4
		// 0.0.0.0/8 ("this host on this network")
		if v4[0] == 0 {
			return true
		}
	}
	if ip.IsLoopback() && !allowLoopback() {
		return true
	}
	if ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() {
		return true
	}
	if ip.Equal(net.ParseIP("100.100.100.200")) || ip.Equal(net.ParseIP("fd00:ec2::254")) {
		return true
	}
	return false
}

// SafeDialContext resolves host once, validates every resolved IP against the SSRF
// blocklist, and dials the validated IP literal directly (preventing DNS-rebinding TOCTOU).
func SafeDialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, fmt.Errorf("invalid dial address %q: %w", addr, err)
	}
	if err := checkHostname(host); err != nil {
		return nil, fmt.Errorf("outbound dial %q blocked: %w", host, err)
	}
	ips, err := resolve(ctx, host)
	if err != nil {
		return nil, fmt.Errorf("resolve outbound host %q: %w", host, err)
	}
	if len(ips) == 0 {
		return nil, fmt.Errorf("outbound host %q resolved to no addresses", host)
	}
	for _, ip := range ips {
		if blocked(ip) {
			return nil, fmt.Errorf("outbound dial %q resolved to blocked address %s", host, ip)
		}
	}

	dialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	var lastErr error
	for _, ip := range ips {
		conn, dErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if dErr == nil {
			return conn, nil
		}
		lastErr = dErr
	}
	return nil, lastErr
}

// NewSafeTransport clones base (or http.DefaultTransport) and installs SafeDialContext.
func NewSafeTransport(base *http.Transport) *http.Transport {
	var tr *http.Transport
	if base != nil {
		tr = base.Clone()
	} else if def, ok := http.DefaultTransport.(*http.Transport); ok {
		tr = def.Clone()
	} else {
		tr = &http.Transport{}
	}
	tr.DialContext = SafeDialContext
	return tr
}

// NewSafeClient returns an *http.Client that enforces SafeDialContext and validates redirects.
func NewSafeClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout:   timeout,
		Transport: NewSafeTransport(nil),
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return fmt.Errorf("too many redirects")
			}
			return Check(req.URL.String())
		},
	}
}
