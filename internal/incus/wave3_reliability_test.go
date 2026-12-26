package incus

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestParsePrometheusMetricsSkipsIdleAndIowait(t *testing.T) {
	raw := `
incus_cpu_seconds_total{cpu="0",mode="idle",name="win-vm",project="default",type="virtual-machine"} 9000.0
incus_cpu_seconds_total{cpu="1",mode="idle",name="win-vm",project="default",type="virtual-machine"} 9000.0
incus_cpu_seconds_total{cpu="0",mode="iowait",name="win-vm",project="default",type="virtual-machine"} 50.0
incus_cpu_seconds_total{cpu="0",mode="user",name="win-vm",project="default",type="virtual-machine"} 12.5
incus_cpu_seconds_total{cpu="0",mode="system",name="win-vm",project="default",type="virtual-machine"} 3.5
incus_cpu_seconds_total{cpu="0",mode="user",name="ct1",project="default",type="container"} 7.0
`
	snaps := ParsePrometheusMetrics(raw)
	vm := snaps["default/win-vm"]
	if vm == nil || vm.CPUSecondsTotal == nil {
		t.Fatalf("expected win-vm CPUSecondsTotal parsed")
	}
	if *vm.CPUSecondsTotal != 16.0 {
		t.Fatalf("expected idle+iowait skipped -> 16.0s, got %f", *vm.CPUSecondsTotal)
	}
	ct := snaps["default/ct1"]
	if ct == nil || ct.CPUSecondsTotal == nil || *ct.CPUSecondsTotal != 7.0 {
		t.Fatalf("expected ct1 CPUSecondsTotal=7.0, got %+v", ct)
	}
}

func TestMultiMemberEndpointFailover(t *testing.T) {
	var node1Hits, node2Hits atomic.Int32
	node1 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		node1Hits.Add(1)
		http.Error(w, "node1 draining", http.StatusServiceUnavailable)
	}))
	defer node1.Close()

	node2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		node2Hits.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"type": "sync",
			"metadata": map[string]any{
				"environment": map[string]any{"server_version": "7.8", "server_clustered": true},
			},
		})
	}))
	defer node2.Close()

	c, err := NewHTTPConnector(HostRecord{
		TransportType: TransportMTLS,
		Endpoint:      node1.URL,
	}, HostCredentials{})
	if err != nil {
		t.Fatal(err)
	}
	c.UpdateClusterEndpoints([]string{node1.URL, node2.URL})

	info, err := c.GetServerInfo(context.Background())
	if err != nil {
		t.Fatalf("expected automatic failover to node2, got error: %v", err)
	}
	if info.Environment.ServerVersion != "7.8" {
		t.Fatalf("unexpected server version: %q", info.Environment.ServerVersion)
	}
	if c.currentBaseURL() != node2.URL {
		t.Fatalf("expected activeBaseURL switched to %s, got %s", node2.URL, c.currentBaseURL())
	}
	// Subsequent request should go directly to node2 without hitting node1 again.
	before1 := node1Hits.Load()
	if _, err := c.GetServerInfo(context.Background()); err != nil {
		t.Fatal(err)
	}
	if node1Hits.Load() != before1 {
		t.Fatalf("expected subsequent request to stick to healthy node2")
	}
}

func TestWaitOperationNativeWaitAndErrorPropagation(t *testing.T) {
	var waitCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/1.0/operations/op-ok/wait" {
			waitCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type":     "sync",
				"metadata": map[string]any{"id": "op-ok", "status": "Success", "status_code": 200},
			})
			return
		}
		if r.URL.Path == "/1.0/operations/op-fail/wait" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type":     "sync",
				"metadata": map[string]any{"id": "op-fail", "status": "Failure", "status_code": 400, "err": "zfs quota exceeded"},
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	c, err := NewHTTPConnector(HostRecord{TransportType: TransportMTLS, Endpoint: srv.URL}, HostCredentials{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.WaitOperation(context.Background(), "op-ok"); err != nil {
		t.Fatalf("WaitOperation(op-ok) failed: %v", err)
	}
	if waitCalls.Load() != 1 {
		t.Fatalf("expected native /wait endpoint to be called once, got %d", waitCalls.Load())
	}
	if _, err := c.WaitOperation(context.Background(), "op-fail"); err == nil || !strings.Contains(err.Error(), "zfs quota exceeded") {
		t.Fatalf("expected op-fail error propagated, got %v", err)
	}
}

func TestCopyInstanceIntraClusterAndStorageVolumeTargets(t *testing.T) {
	var copyPayload map[string]any
	var copyTarget string
	var customStateTarget string
	var rootStateCalled atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/1.0/instances":
			copyTarget = r.URL.Query().Get("target")
			_ = json.NewDecoder(r.Body).Decode(&copyPayload)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type":     "async",
				"metadata": map[string]any{"id": "copy-op", "status_code": 103},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/1.0/storage-pools/default/volumes":
			if r.URL.Query().Get("all-projects") != "true" {
				t.Errorf("expected all-projects=true on ListStorageVolumes")
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type": "sync",
				"metadata": []map[string]any{
					{"name": "app-data", "type": "custom", "project": "default", "location": "inkydinkythree"},
					{"name": "vm1", "type": "virtual-machine", "project": "default", "location": "inkydinkydoo"},
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/1.0/storage-pools/default/volumes/custom/app-data/state":
			customStateTarget = r.URL.Query().Get("target")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type":     "sync",
				"metadata": map[string]any{"usage": map[string]any{"used": 1024, "total": 4096}},
			})
		case strings.Contains(r.URL.Path, "/volumes/virtual-machine/vm1/state"):
			rootStateCalled.Add(1)
			http.NotFound(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c, err := NewHTTPConnector(HostRecord{TransportType: TransportMTLS, Endpoint: srv.URL}, HostCredentials{})
	if err != nil {
		t.Fatal(err)
	}

	op, err := c.CopyInstanceIntraCluster(context.Background(), "default", "ct1", "inkdinkytoo", "ct1-copy", "default", true)
	if err != nil || op == nil || op.ID != "copy-op" {
		t.Fatalf("CopyInstanceIntraCluster failed: op=%+v err=%v", op, err)
	}
	if copyTarget != "inkdinkytoo" {
		t.Fatalf("expected target=inkdinkytoo, got %q", copyTarget)
	}
	srcMap, _ := copyPayload["source"].(map[string]any)
	if srcMap["type"] != "copy" || srcMap["source"] != "ct1" {
		t.Fatalf("expected source.type=copy, got %+v", srcMap)
	}

	vols, err := c.ListStorageVolumes(context.Background(), "default")
	if err != nil || len(vols) != 2 {
		t.Fatalf("ListStorageVolumes failed: len=%d err=%v", len(vols), err)
	}
	if customStateTarget != "inkydinkythree" {
		t.Fatalf("expected custom volume /state to include ?target=inkydinkythree, got %q", customStateTarget)
	}
	if rootStateCalled.Load() != 0 {
		t.Fatalf("expected redundant /state on VM root volume to be skipped")
	}
}

func TestDualPinTLSRotationAndCertExpiryWarnings(t *testing.T) {
	// Generate a self-signed cert expiring in 10 days.
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "incus-test"},
		NotBefore:    now.Add(-time.Hour),
		NotAfter:     now.Add(10 * 24 * time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	sum := sha256.Sum256(der)
	fp := "SHA256:" + hex.EncodeToString(sum[:])

	// Dual-pin fingerprint: old + current separated by comma.
	c, err := NewHTTPConnector(HostRecord{
		TransportType:      TransportMTLS,
		Endpoint:           "https://127.0.0.1:8443",
		TLSCertFingerprint: "SHA256:0000000000000000000000000000000000000000000000000000000000000000," + fp,
	}, HostCredentials{
		ServerCertPEM: string(certPEM),
	})
	if err != nil {
		t.Fatal(err)
	}
	tr := c.client.Transport.(*http.Transport)
	if err := tr.TLSClientConfig.VerifyPeerCertificate([][]byte{der}, nil); err != nil {
		t.Fatalf("expected dual-pin fingerprint to accept rotated cert: %v", err)
	}
	warnings := c.CertExpiryWarnings(now)
	if len(warnings) != 1 || !strings.Contains(warnings[0], "expires in") {
		t.Fatalf("expected <30d expiry warning, got %v", warnings)
	}
}
