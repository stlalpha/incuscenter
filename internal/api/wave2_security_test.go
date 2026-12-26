package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"incuscenter/internal/auth"
	"incuscenter/internal/config"
	"incuscenter/internal/incus"
)

func TestWave2WebSocketOriginAndVGAOpOwnership(t *testing.T) {
	srv, authSvc, handler, cleanup := newTestAPIServer(t, "wave2_ws")
	defer cleanup()
	ctx := context.Background()

	// Origin checks
	reqSame := httptest.NewRequest(http.MethodGet, "https://192.168.6.61:8444/api/v1/hosts/h1/instances/vm1/exec", nil)
	reqSame.Host = "192.168.6.61:8444"
	reqSame.Header.Set("Origin", "https://192.168.6.61:8444")
	reqSame.Header.Set("Sec-Fetch-Site", "same-origin")
	if !srv.checkWSOrigin(reqSame) {
		t.Fatalf("expected exact same-origin WS upgrade to be allowed")
	}

	reqCrossPort := httptest.NewRequest(http.MethodGet, "https://192.168.6.61:8444/api/v1/hosts/h1/instances/vm1/exec", nil)
	reqCrossPort.Host = "192.168.6.61:8444"
	reqCrossPort.Header.Set("Origin", "http://192.168.6.61:3000")
	reqCrossPort.Header.Set("Sec-Fetch-Site", "same-site")
	if srv.checkWSOrigin(reqCrossPort) {
		t.Fatalf("expected cross-port same-site WS upgrade to be rejected")
	}

	reqEvil := httptest.NewRequest(http.MethodGet, "https://192.168.6.61:8444/api/v1/hosts/h1/instances/vm1/exec", nil)
	reqEvil.Host = "192.168.6.61:8444"
	reqEvil.Header.Set("Origin", "https://evil.example.com")
	if srv.checkWSOrigin(reqEvil) {
		t.Fatalf("expected cross-origin WS upgrade to be rejected")
	}

	// VGA op ownership enforcement
	opUser, err := authSvc.CreateUser(ctx, "ws-op", "Op", "OpPass123!", auth.RoleOperator)
	if err != nil {
		t.Fatal(err)
	}
	opTok, _, err := authSvc.IssueSession(ctx, opUser, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}
	// Seed a live HTTP host pointing at a stub server so getHTTPConnector succeeds.
	incusStub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))
	defer incusStub.Close()
	if _, err := srv.db.ExecContext(ctx, `INSERT INTO hosts(id, name, transport_type, endpoint, status) VALUES('h1', 'host1', 'mtls', ?, 'online')`, incusStub.URL); err != nil {
		t.Fatal(err)
	}
	srv.registerVGAOp("op-vm-a", "h1", "default", "vm-a", opUser.ID)

	reqHijack := httptest.NewRequest(http.MethodGet, "/api/v1/hosts/h1/instances/vm-b/console/vga-ws?op=op-vm-a&secret=abc", nil)
	reqHijack.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: opTok})
	rr := httptest.NewRecorder()
	handler.ServeHTTP(rr, reqHijack)
	if rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when attaching VGA op for vm-a onto vm-b, got %d (%s)", rr.Code, rr.Body.String())
	}
}

func TestWave2CSRFAndOptInDevCORS(t *testing.T) {
	t.Setenv("INCUSCENTER_DEV_CORS_ORIGIN", "")
	t.Setenv("INCUSCENTER_DATA_DIR", t.TempDir())
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.StaticDevOrigin != "" {
		t.Fatalf("expected StaticDevOrigin default empty, got %q", cfg.StaticDevOrigin)
	}

	_, authSvc, handler, cleanup := newTestAPIServer(t, "wave2_csrf")
	defer cleanup()
	ctx := context.Background()

	admin, err := authSvc.CreateUser(ctx, "csrf-admin", "Admin", "AdminPass123!", auth.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	tok, _, err := authSvc.IssueSession(ctx, admin, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}

	// 1. Cross-origin POST with cookie is blocked
	req1 := httptest.NewRequest(http.MethodPost, "https://192.168.6.61:8444/api/v1/auth/logout", nil)
	req1.Host = "192.168.6.61:8444"
	req1.Header.Set("Origin", "https://attacker.example")
	req1.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tok})
	rr1 := httptest.NewRecorder()
	handler.ServeHTTP(rr1, req1)
	if rr1.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on cross-origin cookie POST, got %d", rr1.Code)
	}
	if got := rr1.Header().Get("Vary"); !strings.Contains(got, "Origin") {
		t.Fatalf("expected Vary: Origin header, got %q", got)
	}

	// 2. text/plain cookie POST without X-Requested-With is blocked
	req2 := httptest.NewRequest(http.MethodPost, "https://192.168.6.61:8444/api/v1/auth/logout", strings.NewReader(`{}`))
	req2.Host = "192.168.6.61:8444"
	req2.Header.Set("Content-Type", "text/plain")
	req2.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tok})
	rr2 := httptest.NewRecorder()
	handler.ServeHTTP(rr2, req2)
	if rr2.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on text/plain CSRF POST without X-Requested-With, got %d", rr2.Code)
	}

	// 3. Same-origin JSON POST succeeds
	req3 := httptest.NewRequest(http.MethodPost, "https://192.168.6.61:8444/api/v1/auth/logout", nil)
	req3.Host = "192.168.6.61:8444"
	req3.Header.Set("Origin", "https://192.168.6.61:8444")
	req3.Header.Set("Sec-Fetch-Site", "same-origin")
	req3.Header.Set("Content-Type", "application/json")
	req3.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tok})
	rr3 := httptest.NewRecorder()
	handler.ServeHTTP(rr3, req3)
	if rr3.Code != http.StatusOK {
		t.Fatalf("expected 200 on same-origin logout, got %d (%s)", rr3.Code, rr3.Body.String())
	}
}

func TestWave2RBACRedactionAndTokenOwnershipAndClamping(t *testing.T) {
	srv, authSvc, handler, cleanup := newTestAPIServer(t, "wave2_rbac")
	defer cleanup()
	ctx := context.Background()

	admin, err := authSvc.CreateUser(ctx, "rbac-admin", "Admin", "AdminPass123!", auth.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	op, err := authSvc.CreateUser(ctx, "rbac-op", "Operator", "OpPass123!", auth.RoleOperator)
	if err != nil {
		t.Fatal(err)
	}
	viewer, err := authSvc.CreateUser(ctx, "rbac-viewer", "Viewer", "ViewPass123!", auth.RoleViewer)
	if err != nil {
		t.Fatal(err)
	}
	adminSess, _, _ := authSvc.IssueSession(ctx, admin, "127.0.0.1", "test")
	opSess, _, _ := authSvc.IssueSession(ctx, op, "127.0.0.1", "test")
	viewerSess, _, _ := authSvc.IssueSession(ctx, viewer, "127.0.0.1", "test")

	// 1. Seed a host with sensitive instance config keys and verify /api/v1/inventory and /iac redact for Viewer only.
	if _, err := srv.collector.CreateHost(ctx, incus.HostRecord{
		ID:            "demo-sec",
		Name:          "demo-sec",
		TransportType: incus.TransportDemo,
		Endpoint:      "demo://demo-sec",
	}, incus.HostCredentials{}); err != nil {
		t.Fatal(err)
	}
	demoConn, _, err := srv.collector.GetConnector(ctx, "demo-sec")
	if err != nil {
		t.Fatal(err)
	}
	insts, err := demoConn.ListInstances(ctx, "default")
	if err != nil || len(insts) == 0 {
		t.Fatalf("demo instances missing: %v", err)
	}
	targetInst := insts[0].Name
	if _, err := demoConn.UpdateInstanceConfig(ctx, "default", targetInst, incus.InstanceConfigPatch{
		Config: map[string]string{
			"cloud-init.user-data": "SUPER_SECRET_CLOUD_INIT",
			"environment.DB_PASS":  "SUPER_SECRET_DB_PASS",
			"user.api_key":         "SUPER_SECRET_USER_KEY",
		},
	}); err != nil {
		t.Fatal(err)
	}
	srv.collector.PollHost(ctx, "demo-sec")

	reqV := httptest.NewRequest(http.MethodGet, "/api/v1/inventory", nil)
	reqV.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: viewerSess})
	rrV := httptest.NewRecorder()
	handler.ServeHTTP(rrV, reqV)
	if rrV.Code != http.StatusOK {
		t.Fatalf("viewer inventory failed: %d", rrV.Code)
	}
	if strings.Contains(rrV.Body.String(), "SUPER_SECRET") {
		t.Fatalf("viewer inventory leaked sensitive config keys: %s", rrV.Body.String())
	}

	// Viewer IaC export also redacts sensitive keys.
	reqIaC := httptest.NewRequest(http.MethodGet, "/api/v1/hosts/demo-sec/instances/"+targetInst+"/iac?project=default", nil)
	reqIaC.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: viewerSess})
	rrIaC := httptest.NewRecorder()
	handler.ServeHTTP(rrIaC, reqIaC)
	if rrIaC.Code != http.StatusOK {
		t.Fatalf("viewer IaC export failed: %d", rrIaC.Code)
	}
	if strings.Contains(rrIaC.Body.String(), "SUPER_SECRET") {
		t.Fatalf("viewer IaC export leaked sensitive config keys: %s", rrIaC.Body.String())
	}

	// Admin still sees the unredacted config (collector cache was NOT mutated).
	reqA := httptest.NewRequest(http.MethodGet, "/api/v1/inventory", nil)
	reqA.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: adminSess})
	rrA := httptest.NewRecorder()
	handler.ServeHTTP(rrA, reqA)
	if !strings.Contains(rrA.Body.String(), "SUPER_SECRET_CLOUD_INIT") {
		t.Fatalf("admin inventory unexpectedly lost sensitive config (cache mutated?)")
	}

	// 2. Operator cannot revoke Admin's API token.
	rawAdminTok, adminTokInfo, err := authSvc.CreateAPIToken(ctx, admin, "admin-ci", auth.RoleAdmin, 7)
	if err != nil {
		t.Fatal(err)
	}
	reqRevoke := httptest.NewRequest(http.MethodDelete, "/api/v1/auth/tokens/"+adminTokInfo.ID, nil)
	reqRevoke.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: opSess})
	rrRevoke := httptest.NewRecorder()
	handler.ServeHTTP(rrRevoke, reqRevoke)
	if rrRevoke.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when operator tries to revoke admin API token, got %d (%s)", rrRevoke.Code, rrRevoke.Body.String())
	}

	// 3. Demoting admin clamps their existing admin API token to viewer AND revokes their sessions!
	if _, err := authSvc.UpdateUser(ctx, admin.ID, admin.DisplayName, auth.RoleViewer, true, ""); err != nil {
		t.Fatal(err)
	}
	clampedUser, _, err := authSvc.ValidateAPIToken(ctx, rawAdminTok)
	if err != nil {
		t.Fatalf("ValidateAPIToken after demotion failed: %v", err)
	}
	if clampedUser.Role != auth.RoleViewer {
		t.Fatalf("expected demoted admin's API token to be clamped to viewer, got %s", clampedUser.Role)
	}
	if _, _, err := authSvc.ValidateSession(ctx, adminSess); err == nil {
		t.Fatalf("expected existing session to be revoked after role change")
	}
}

func TestWave2TrustedProxiesClientIPAndProxyReloadEnum(t *testing.T) {
	srv, _, _, cleanup := newTestAPIServer(t, "wave2_proxy")
	defer cleanup()

	// Without trusted proxies, X-Forwarded-For is ignored.
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = "127.0.0.1:43210"
	req.Header.Set("X-Forwarded-For", "203.0.113.5, 192.168.6.50")
	if got := srv.clientIP(req); got != "127.0.0.1" {
		t.Fatalf("expected 127.0.0.1 without trusted proxies, got %s", got)
	}

	// With 127.0.0.1/32 trusted, rightmost untrusted XFF IP is returned.
	srv.SetTrustedProxies("127.0.0.1/32,::1/128")
	if got := srv.clientIP(req); got != "192.168.6.50" {
		t.Fatalf("expected 192.168.6.50 from trusted proxy XFF, got %s", got)
	}

	// Untrusted direct peer spoofing XFF is ignored even when trusted proxies are configured.
	reqSpoof := httptest.NewRequest(http.MethodGet, "/", nil)
	reqSpoof.RemoteAddr = "192.168.6.99:12345"
	reqSpoof.Header.Set("X-Forwarded-For", "10.0.0.1")
	if got := srv.clientIP(reqSpoof); got != "192.168.6.99" {
		t.Fatalf("expected peer IP 192.168.6.99 when peer is not trusted proxy, got %s", got)
	}

	// Proxy reload command allowlist rejects shell injection.
	if _, ok := allowedProxyReloadCommand("caddy; id"); ok {
		t.Fatalf("expected shell-injected reload command to be rejected")
	}
	if argv, ok := allowedProxyReloadCommand("systemctl reload caddy"); !ok || len(argv) != 3 {
		t.Fatalf("expected systemctl reload caddy to be allowed, got %v %v", argv, ok)
	}
}

func TestWave2TOTPReplayAndDisableAndBackupDataDir(t *testing.T) {
	srv, authSvc, handler, cleanup := newTestAPIServer(t, "wave2_totp")
	defer cleanup()
	ctx := context.Background()

	u, err := authSvc.CreateUser(ctx, "totp-u", "TOTP User", "StrongPass123!", auth.RoleOperator)
	if err != nil {
		t.Fatal(err)
	}
	secret, err := auth.GenerateTOTPSecret()
	if err != nil {
		t.Fatal(err)
	}
	encSec, err := srv.vault.Encrypt([]byte(secret))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := srv.db.ExecContext(ctx, `UPDATE users SET totp_enabled = 1, totp_secret_enc = ? WHERE id = ?`, encSec, u.ID); err != nil {
		t.Fatal(err)
	}
	plainCodes, hashes, err := auth.GenerateRecoveryCodes(2)
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.storeUserRecoveryCodes(ctx, u.ID, hashes); err != nil {
		t.Fatal(err)
	}

	// 1. TOTP code works once and replay in same 30s step fails.
	code, err := auth.GenerateTOTPCode(secret, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if ok, _ := srv.verifyUserTOTPOrRecovery(ctx, u.ID, code); !ok {
		t.Fatalf("expected first TOTP verification to succeed")
	}
	if ok, _ := srv.verifyUserTOTPOrRecovery(ctx, u.ID, code); ok {
		t.Fatalf("expected replayed TOTP code in same step to be rejected")
	}

	// 2. Recovery code works once and replay fails.
	if ok, usedRec := srv.verifyUserTOTPOrRecovery(ctx, u.ID, plainCodes[0]); !ok || !usedRec {
		t.Fatalf("expected first recovery code verification to succeed")
	}
	if ok, _ := srv.verifyUserTOTPOrRecovery(ctx, u.ID, plainCodes[0]); ok {
		t.Fatalf("expected reused recovery code to be rejected")
	}

	// 3. Password-only 2FA self-disable is rejected; valid recovery code succeeds.
	tok, _, _ := authSvc.IssueSession(ctx, u, "127.0.0.1", "test")
	callDisable := func(body map[string]string) int {
		b, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/totp/disable", bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tok})
		rr := httptest.NewRecorder()
		handler.ServeHTTP(rr, req)
		return rr.Code
	}
	if status := callDisable(map[string]string{"password": "StrongPass123!"}); status != http.StatusUnauthorized {
		t.Fatalf("expected 401 on password-only TOTP disable, got %d", status)
	}
	if status := callDisable(map[string]string{"code": plainCodes[1]}); status != http.StatusOK {
		t.Fatalf("expected 200 on recovery-code TOTP disable, got %d", status)
	}

	// 4. Off-host backup path rejects DataDir.
	dataDir := t.TempDir()
	srv.SetDataDir(dataDir)
	if err := validateOffHostDirPath(filepath.Join(dataDir, "backups"), srv.dataDir); err == nil {
		t.Fatalf("expected backup target inside DataDir to be rejected")
	}
}

func TestWave5OTADisableAndSecurityHeaders(t *testing.T) {
	t.Setenv("INCUSCENTER_DISABLE_OTA", "true")
	srv, authSvc, handler, cleanup := newTestAPIServer(t, "wave5_ota_csp")
	defer cleanup()
	srv.SetTrustedProxies("127.0.0.1/32")
	ctx := context.Background()

	admin, err := authSvc.CreateUser(ctx, "w5-admin", "Admin", "AdminPass123!", auth.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	tok, _, err := authSvc.IssueSession(ctx, admin, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}

	// OTA apply must be blocked when INCUSCENTER_DISABLE_OTA=true.
	reqOTA := httptest.NewRequest(http.MethodPost, "/api/v1/ops/ota/apply", strings.NewReader(`{}`))
	reqOTA.RemoteAddr = "127.0.0.1:12345"
	reqOTA.Header.Set("X-Forwarded-Proto", "https")
	reqOTA.Header.Set("Content-Type", "application/json")
	reqOTA.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tok})
	rrOTA := httptest.NewRecorder()
	handler.ServeHTTP(rrOTA, reqOTA)
	if rrOTA.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when OTA is disabled, got %d (%s)", rrOTA.Code, rrOTA.Body.String())
	}
	if csp := rrOTA.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "default-src 'self'") {
		t.Fatalf("expected Content-Security-Policy header, got %q", csp)
	}
	if hsts := rrOTA.Header().Get("Strict-Transport-Security"); !strings.Contains(hsts, "max-age=") {
		t.Fatalf("expected Strict-Transport-Security on HTTPS proxy request, got %q", hsts)
	}
}
