package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"

	"incuscenter/internal/auth"
	"incuscenter/internal/config"
)

func TestSecurityHardeningOIDCAndSSHUser(t *testing.T) {
	srv, authSvc, handler, cleanup := newTestAPIServer(t, "sec_hardening")
	defer cleanup()
	ctx := context.Background()

	admin, err := authSvc.CreateUser(ctx, "sec-admin", "Admin", "AdminPass123!", auth.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	adminTok, _, err := authSvc.IssueSession(ctx, admin, "127.0.0.1", "test")
	if err != nil {
		t.Fatal(err)
	}

	call := func(method, path string, body any) *httptest.ResponseRecorder {
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		req := httptest.NewRequest(method, path, &buf)
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: adminTok})
		rr := httptest.NewRecorder()
		handler.ServeHTTP(rr, req)
		return rr
	}

	// 1. OIDC config validation: reject missing redirect_url, http issuer, wrong path, or non-loopback http redirect.
	badOIDCs := []map[string]any{
		{"enabled": true, "issuer_url": "https://idp.example.com", "client_id": "cid", "redirect_url": ""},
		{"enabled": true, "issuer_url": "http://idp.example.com", "client_id": "cid", "redirect_url": "https://app.example.com/api/v1/auth/oidc/callback"},
		{"enabled": true, "issuer_url": "https://idp.example.com", "client_id": "cid", "redirect_url": "http://app.example.com/api/v1/auth/oidc/callback"},
		{"enabled": true, "issuer_url": "https://idp.example.com", "client_id": "cid", "redirect_url": "https://app.example.com/wrong/path"},
	}
	for i, payload := range badOIDCs {
		rr := call(http.MethodPut, "/api/v1/auth/oidc/config", payload)
		if rr.Code != http.StatusBadRequest {
			t.Errorf("bad OIDC case %d: got %d, want 400 (%s)", i, rr.Code, rr.Body.String())
		}
	}
	// Valid HTTPS OIDC config succeeds.
	if rr := call(http.MethodPut, "/api/v1/auth/oidc/config", map[string]any{
		"enabled": true, "issuer_url": "https://idp.example.com", "client_id": "cid",
		"redirect_url": "https://app.example.com/api/v1/auth/oidc/callback",
	}); rr.Code != http.StatusOK {
		t.Fatalf("valid OIDC config rejected: %d %s", rr.Code, rr.Body.String())
	}

	// 2. SSH key deploy rejects shell-injection target_user values.
	if _, err := srv.db.ExecContext(ctx, `INSERT INTO automation_ssh_keys (id, name, public_key, fingerprint, created_by) VALUES ('k1', 'test-key', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest test@host', 'SHA256:test', 'sec-admin')`); err != nil {
		t.Fatal(err)
	}
	for _, badUser := range []string{"x;id;", "../root", "root && id", "UPPER"} {
		rr := call(http.MethodPost, "/api/v1/automation/ssh-keys/k1/deploy", map[string]any{
			"target_user": badUser,
			"targets":     []map[string]string{{"host_id": "h1", "project": "default", "instance_name": "vm1"}},
		})
		if rr.Code != http.StatusBadRequest {
			t.Errorf("bad target_user %q: got %d, want 400 (%s)", badUser, rr.Code, rr.Body.String())
		}
	}

	// 3. Metadata webhook URLs are rejected. Loopback is still allowed.
	if rr := call(http.MethodPost, "/api/v1/webhooks", map[string]any{
		"name": "meta", "url": "http://169.254.169.254/latest/meta-data",
	}); rr.Code != http.StatusBadRequest {
		t.Errorf("metadata webhook: got %d, want 400 (%s)", rr.Code, rr.Body.String())
	}

	// 4. Admin can bind an existing user to an OIDC subject, and cannot reuse it.
	if rr := call(http.MethodPut, "/api/v1/users/"+itoa(admin.ID)+"/oidc-sub", map[string]any{
		"oidc_sub": "idp|admin-subject",
	}); rr.Code != http.StatusOK {
		t.Fatalf("bind oidc_sub: got %d %s", rr.Code, rr.Body.String())
	}
	other, err := authSvc.CreateUser(ctx, "sec-other", "Other", "OtherPass123!", auth.RoleViewer)
	if err != nil {
		t.Fatal(err)
	}
	if rr := call(http.MethodPut, "/api/v1/users/"+itoa(other.ID)+"/oidc-sub", map[string]any{
		"oidc_sub": "idp|admin-subject",
	}); rr.Code != http.StatusConflict {
		t.Errorf("duplicate oidc_sub: got %d, want 409 (%s)", rr.Code, rr.Body.String())
	}

	// 5. JSON bodies over 1 MiB are refused.
	big := bytes.Repeat([]byte("a"), 1<<20+10)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(big))
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()
	handler.ServeHTTP(rr, req)
	if rr.Code != http.StatusBadRequest {
		t.Errorf("oversized body: got %d, want 400 (%s)", rr.Code, rr.Body.String())
	}
}

func itoa(n int64) string {
	return strconv.FormatInt(n, 10)
}

func TestOIDCGroupRoleMappingAndEnvSync(t *testing.T) {
	srv, authSvc, handler, cleanup := newTestAPIServer(t, "oidc_group_rbac")
	defer cleanup()
	ctx := context.Background()

	var currentSub, currentUser string
	var currentGroups []string
	var idp *httptest.Server
	idp = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"issuer":                 idp.URL,
				"authorization_endpoint": idp.URL + "/authorize",
				"token_endpoint":         idp.URL + "/token",
				"userinfo_endpoint":      idp.URL + "/userinfo",
			})
		case "/token":
			_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "tok-123"})
		case "/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"sub":                currentSub,
				"preferred_username": currentUser,
				"name":               currentUser,
				"groups":             currentGroups,
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer idp.Close()
	srv.oidcTransport = idp.Client().Transport

	err := srv.SyncOIDCConfigFromEnv(ctx, config.OIDCEnvConfig{
		Configured:      true,
		Enabled:         true,
		ProviderName:    "Authentik",
		IssuerURL:       idp.URL,
		ClientID:        "incuscenter-cid",
		ClientSecret:    "super-secret-value",
		RedirectURL:     "https://icenter.lan.themcbros.com/api/v1/auth/oidc/callback",
		DefaultRole:     "viewer",
		AutoCreateUsers: true,
		GroupsClaim:     "groups",
		AdminGroup:      "mc-infra-admins",
		OperatorGroup:   "mc-operators",
	})
	if err != nil {
		t.Fatalf("SyncOIDCConfigFromEnv failed: %v", err)
	}

	runOIDCLogin := func(sub, username string, groups []string) *auth.User {
		t.Helper()
		currentSub = sub
		currentUser = username
		currentGroups = groups

		loginReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/login", nil)
		loginRR := httptest.NewRecorder()
		handler.ServeHTTP(loginRR, loginReq)
		if loginRR.Code != http.StatusFound {
			t.Fatalf("oidc login got %d: %s", loginRR.Code, loginRR.Body.String())
		}
		loc, err := url.Parse(loginRR.Header().Get("Location"))
		if err != nil {
			t.Fatalf("parse authorize redirect: %v", err)
		}
		state := loc.Query().Get("state")
		if state == "" {
			t.Fatal("missing state in authorize redirect")
		}
		cbReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/callback?code=abc&state="+url.QueryEscape(state), nil)
		for _, c := range loginRR.Result().Cookies() {
			cbReq.AddCookie(c)
		}
		cbRR := httptest.NewRecorder()
		handler.ServeHTTP(cbRR, cbReq)
		if cbRR.Code != http.StatusFound {
			t.Fatalf("oidc callback got %d: %s", cbRR.Code, cbRR.Body.String())
		}
		u, err := authSvc.GetUserByOIDCSub(ctx, sub)
		if err != nil {
			t.Fatalf("GetUserByOIDCSub(%s): %v", sub, err)
		}
		return u
	}

	// Admin group member gets RoleAdmin.
	uAdmin := runOIDCLogin("sub-grady", "grady", []string{"app-users", "mc-infra-admins"})
	if uAdmin.Role != auth.RoleAdmin {
		t.Fatalf("grady role = %q, want admin", uAdmin.Role)
	}
	// Non-admin app-users member gets RoleViewer.
	uViewer := runOIDCLogin("sub-bill", "bill", []string{"app-users"})
	if uViewer.Role != auth.RoleViewer {
		t.Fatalf("bill role = %q, want viewer", uViewer.Role)
	}
	// Promoting bill to mc-operators syncs role to RoleOperator on next login.
	uPromoted := runOIDCLogin("sub-bill", "bill", []string{"app-users", "mc-operators"})
	if uPromoted.Role != auth.RoleOperator {
		t.Fatalf("promoted bill role = %q, want operator", uPromoted.Role)
	}
	// Removing mc-operators demotes back to RoleViewer on next login.
	uDemoted := runOIDCLogin("sub-bill", "bill", []string{"app-users"})
	if uDemoted.Role != auth.RoleViewer {
		t.Fatalf("demoted bill role = %q, want viewer", uDemoted.Role)
	}
}
