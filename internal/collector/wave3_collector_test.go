package collector

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"incuscenter/internal/crypto"
	"incuscenter/internal/db"
	"incuscenter/internal/incus"
)

func TestCollector3NodeMemberResourcesPoolsAndCredMerge(t *testing.T) {
	ctx := context.Background()
	sqlDB, err := db.Open(filepath.Join(t.TempDir(), "w3.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	vault, _ := crypto.NewVault([]byte("0123456789abcdef0123456789abcdef"))
	mgr := NewManager(sqlDB, vault, 15*time.Second, 24*time.Hour)

	// 1. Test non-destructive credential merge on UpdateHost.
	h, err := mgr.CreateHost(ctx, incus.HostRecord{
		Name:          "cluster-a",
		TransportType: incus.TransportDemo,
		Endpoint:      "demo://cluster-a",
		Enabled:       true,
	}, incus.HostCredentials{
		ClientCertPEM: "CERT-1",
		ClientKeyPEM:  "KEY-1",
		ServerCertPEM: "SERVER-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	// Update only ClientCertPEM; ClientKeyPEM and ServerCertPEM must be preserved!
	if _, err := mgr.UpdateHost(ctx, h.ID, *h, incus.HostCredentials{
		ClientCertPEM: "CERT-2",
	}); err != nil {
		t.Fatal(err)
	}
	gotCreds, err := mgr.GetHostCredentials(ctx, h.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotCreds.ClientCertPEM != "CERT-2" || gotCreds.ClientKeyPEM != "KEY-1" || gotCreds.ServerCertPEM != "SERVER-1" {
		t.Fatalf("expected non-destructive credential merge, got %+v", gotCreds)
	}

	// 2. Test 3-node cluster per-member ResourcesOn + StoragePoolsOn aggregation + batched metrics tx.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		target := r.URL.Query().Get("target")
		switch r.URL.Path {
		case "/1.0":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type": "sync",
				"metadata": map[string]any{
					"environment": map[string]any{"server_version": "7.8", "server_clustered": true},
				},
			})
		case "/1.0/cluster/members":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type": "sync",
				"metadata": []map[string]any{
					{"server_name": "node1", "status": "Online", "url": "https://192.168.6.60:8443"},
					{"server_name": "node2", "status": "Online", "url": "https://192.168.6.159:8443"},
					{"server_name": "node3", "status": "Online", "url": "https://192.168.6.61:8443"},
				},
			})
		case "/1.0/resources":
			cpus := 16
			mem := int64(32 << 30)
			if target == "node3" {
				cpus = 40
				mem = int64(377 << 30)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type": "sync",
				"metadata": map[string]any{
					"cpu":    map[string]any{"total": cpus},
					"memory": map[string]any{"total": mem, "used": int64(8 << 30)},
				},
			})
		case "/1.0/projects":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type":     "sync",
				"metadata": []map[string]any{{"name": "default"}},
			})
		case "/1.0/instances":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type": "sync",
				"metadata": []map[string]any{
					{"name": "vm-a", "type": "virtual-machine", "project": "default", "location": "node3", "status": "Running"},
				},
			})
		case "/1.0/storage-pools":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type":     "sync",
				"metadata": []map[string]any{{"name": "default", "driver": "zfs", "status": "Created"}},
			})
		case "/1.0/storage-pools/default/resources":
			tot := int64(1000 << 30)
			if target == "node3" {
				tot = int64(700 << 30)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type":     "sync",
				"metadata": map[string]any{"space": map[string]any{"used": int64(100 << 30), "total": tot}},
			})
		case "/1.0/storage-pools/default/volumes", "/1.0/networks", "/1.0/profiles":
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "sync", "metadata": []any{}})
		case "/1.0/metrics":
			if target == "node3" {
				_, _ = w.Write([]byte("incus_cpu_seconds_total{cpu=\"0\",mode=\"idle\",name=\"vm-a\",project=\"default\",type=\"virtual-machine\"} 5000\nincus_cpu_seconds_total{cpu=\"0\",mode=\"user\",name=\"vm-a\",project=\"default\",type=\"virtual-machine\"} 10\n"))
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	h3, err := mgr.CreateHost(ctx, incus.HostRecord{
		Name:          "homelab-3node",
		TransportType: incus.TransportMTLS,
		Endpoint:      srv.URL,
		Enabled:       true,
	}, incus.HostCredentials{})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := incus.NewHTTPConnector(*h3, incus.HostCredentials{})
	if err != nil {
		t.Fatal(err)
	}
	mgr.RegisterConnector(h3.ID, conn)
	mgr.PollHost(ctx, h3.ID)

	snap, err := mgr.GetHostSnapshot(ctx, h3.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.MemberResources) != 3 {
		t.Fatalf("expected 3 member resource snapshots, got %d", len(snap.MemberResources))
	}
	// Total CPU = 16 + 16 + 40 = 72
	if snap.Resources == nil || snap.Resources.CPU.Total != 72 {
		t.Fatalf("expected aggregated cluster CPU total=72, got %+v", snap.Resources)
	}
	// Total local ZFS pool 'default' = 1000 + 1000 + 700 = 2700 GiB
	if len(snap.StoragePools) != 1 || snap.StoragePools[0].SpaceTotal == nil || *snap.StoragePools[0].SpaceTotal != int64(2700<<30) {
		t.Fatalf("expected aggregated local ZFS pool total=2700GiB, got %+v", snap.StoragePools)
	}
	// Verify metrics were committed cleanly to SQLite.
	var count int
	if err := sqlDB.QueryRow(`SELECT COUNT(*) FROM metric_samples_instance WHERE host_id = ?`, h3.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("expected 1 instance metric row committed in tx, got count=%d err=%v", count, err)
	}
	latest, err := mgr.QueryLatestInstanceMetrics(ctx, h3.ID, 5*time.Minute)
	if err != nil {
		t.Fatalf("QueryLatestInstanceMetrics failed: %v", err)
	}
	if len(latest) != 1 || latest[0].InstanceName != "vm-a" {
		t.Fatalf("expected 1 latest instance metric for vm-a, got %+v", latest)
	}
}
