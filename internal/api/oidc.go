package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"incuscenter/internal/auth"
	"incuscenter/internal/config"
	"incuscenter/internal/crypto"
	"incuscenter/internal/outbound"
)

type oidcConfigRecord struct {
	Enabled         bool      `json:"enabled"`
	ProviderName    string    `json:"provider_name"`
	IssuerURL       string    `json:"issuer_url"`
	ClientID        string    `json:"client_id"`
	HasClientSecret bool      `json:"has_client_secret"`
	RedirectURL     string    `json:"redirect_url"`
	DefaultRole     auth.Role `json:"default_role"`
	AutoCreateUsers bool      `json:"auto_create_users"`
	GroupsClaim     string    `json:"groups_claim"`
	AdminGroup      string    `json:"admin_group"`
	OperatorGroup   string    `json:"operator_group"`
	encryptedSecret string
}

type oidcDiscovery struct {
	Issuer                string `json:"issuer"`
	AuthorizationEndpoint string `json:"authorization_endpoint"`
	TokenEndpoint         string `json:"token_endpoint"`
	UserinfoEndpoint      string `json:"userinfo_endpoint"`
}

func validateOIDCIssuerURL(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return fmt.Errorf("issuer_url must be a valid https:// URL")
	}
	return nil
}

func validateOIDCRedirectURL(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return fmt.Errorf("redirect_url must be a valid URL")
	}
	host := strings.ToLower(u.Hostname())
	isLoopback := host == "localhost" || host == "127.0.0.1"
	if u.Scheme != "https" && !(u.Scheme == "http" && isLoopback) {
		return fmt.Errorf("redirect_url must use https:// (or http:// only for localhost/127.0.0.1)")
	}
	if u.Path != "/api/v1/auth/oidc/callback" || u.RawQuery != "" || u.Fragment != "" {
		return fmt.Errorf("redirect_url path must be exact /api/v1/auth/oidc/callback with no query or fragment")
	}
	return nil
}

func (s *Server) loadOIDCConfig(ctx context.Context) (*oidcConfigRecord, error) {
	cfg := &oidcConfigRecord{
		ProviderName: "SSO (OIDC)",
		DefaultRole:  auth.RoleViewer,
		GroupsClaim:  "groups",
	}
	var enabled, autoCreate int
	var role string
	err := s.db.QueryRowContext(ctx, `
		SELECT enabled, provider_name, issuer_url, client_id, encrypted_client_secret,
		       redirect_url, default_role, auto_create_users,
		       COALESCE(groups_claim, 'groups'), COALESCE(admin_group, ''), COALESCE(operator_group, '')
		FROM oidc_config WHERE id = 1
	`).Scan(&enabled, &cfg.ProviderName, &cfg.IssuerURL, &cfg.ClientID, &cfg.encryptedSecret,
		&cfg.RedirectURL, &role, &autoCreate, &cfg.GroupsClaim, &cfg.AdminGroup, &cfg.OperatorGroup)
	if err == sql.ErrNoRows {
		return cfg, nil
	}
	if err != nil {
		return nil, err
	}
	cfg.Enabled = enabled == 1
	cfg.AutoCreateUsers = autoCreate == 1
	cfg.HasClientSecret = cfg.encryptedSecret != ""
	cfg.DefaultRole = auth.Role(role)
	if strings.TrimSpace(cfg.GroupsClaim) == "" {
		cfg.GroupsClaim = "groups"
	}
	return cfg, nil
}

func (s *Server) saveOIDCConfig(ctx context.Context, cfg oidcConfigRecord, plaintextSecret string) error {
	if auth.RoleLevel(cfg.DefaultRole) == 0 {
		cfg.DefaultRole = auth.RoleViewer
	}
	if strings.TrimSpace(cfg.ProviderName) == "" {
		cfg.ProviderName = "SSO (OIDC)"
	}
	cfg.IssuerURL = strings.TrimRight(strings.TrimSpace(cfg.IssuerURL), "/")
	cfg.RedirectURL = strings.TrimSpace(cfg.RedirectURL)
	cfg.ClientID = strings.TrimSpace(cfg.ClientID)
	cfg.GroupsClaim = strings.TrimSpace(cfg.GroupsClaim)
	if cfg.GroupsClaim == "" {
		cfg.GroupsClaim = "groups"
	}
	cfg.AdminGroup = strings.TrimSpace(cfg.AdminGroup)
	cfg.OperatorGroup = strings.TrimSpace(cfg.OperatorGroup)

	if cfg.Enabled {
		if err := validateOIDCIssuerURL(cfg.IssuerURL); err != nil {
			return err
		}
		if err := validateOIDCRedirectURL(cfg.RedirectURL); err != nil {
			return err
		}
		if cfg.ClientID == "" {
			return fmt.Errorf("client_id is required when OIDC is enabled")
		}
	}
	existing, err := s.loadOIDCConfig(ctx)
	if err != nil {
		return err
	}
	encSecret := existing.encryptedSecret
	if strings.TrimSpace(plaintextSecret) != "" {
		encSecret, err = s.vault.Encrypt([]byte(strings.TrimSpace(plaintextSecret)))
		if err != nil {
			return fmt.Errorf("encrypt client secret failed: %w", err)
		}
	}
	enabledInt, autoInt := 0, 0
	if cfg.Enabled {
		enabledInt = 1
	}
	if cfg.AutoCreateUsers {
		autoInt = 1
	}
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO oidc_config (
			id, enabled, provider_name, issuer_url, client_id, encrypted_client_secret,
			redirect_url, default_role, auto_create_users, groups_claim, admin_group, operator_group, updated_at
		)
		VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
		ON CONFLICT(id) DO UPDATE SET
			enabled = excluded.enabled,
			provider_name = excluded.provider_name,
			issuer_url = excluded.issuer_url,
			client_id = excluded.client_id,
			encrypted_client_secret = excluded.encrypted_client_secret,
			redirect_url = excluded.redirect_url,
			default_role = excluded.default_role,
			auto_create_users = excluded.auto_create_users,
			groups_claim = excluded.groups_claim,
			admin_group = excluded.admin_group,
			operator_group = excluded.operator_group,
			updated_at = CURRENT_TIMESTAMP
	`, enabledInt, strings.TrimSpace(cfg.ProviderName), cfg.IssuerURL,
		cfg.ClientID, encSecret, cfg.RedirectURL, string(cfg.DefaultRole), autoInt,
		cfg.GroupsClaim, cfg.AdminGroup, cfg.OperatorGroup)
	return err
}

// SyncOIDCConfigFromEnv idempotently applies declarative INCUSCENTER_OIDC_* settings on startup.
func (s *Server) SyncOIDCConfigFromEnv(ctx context.Context, envCfg config.OIDCEnvConfig) error {
	if !envCfg.Configured {
		return nil
	}
	return s.saveOIDCConfig(ctx, oidcConfigRecord{
		Enabled:         envCfg.Enabled,
		ProviderName:    envCfg.ProviderName,
		IssuerURL:       envCfg.IssuerURL,
		ClientID:        envCfg.ClientID,
		RedirectURL:     envCfg.RedirectURL,
		DefaultRole:     auth.Role(envCfg.DefaultRole),
		AutoCreateUsers: envCfg.AutoCreateUsers,
		GroupsClaim:     envCfg.GroupsClaim,
		AdminGroup:      envCfg.AdminGroup,
		OperatorGroup:   envCfg.OperatorGroup,
	}, envCfg.ClientSecret)
}

func (s *Server) handleGetOIDCConfig(w http.ResponseWriter, r *http.Request) {
	cfg, err := s.loadOIDCConfig(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"oidc": cfg})
}

func (s *Server) handleUpdateOIDCConfig(w http.ResponseWriter, r *http.Request) {
	actor := auth.UserFromContext(r.Context())
	var req struct {
		Enabled         bool      `json:"enabled"`
		ProviderName    string    `json:"provider_name"`
		IssuerURL       string    `json:"issuer_url"`
		ClientID        string    `json:"client_id"`
		ClientSecret    string    `json:"client_secret"`
		RedirectURL     string    `json:"redirect_url"`
		DefaultRole     auth.Role `json:"default_role"`
		AutoCreateUsers bool      `json:"auto_create_users"`
		GroupsClaim     string    `json:"groups_claim"`
		AdminGroup      string    `json:"admin_group"`
		OperatorGroup   string    `json:"operator_group"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	rec := oidcConfigRecord{
		Enabled:         req.Enabled,
		ProviderName:    req.ProviderName,
		IssuerURL:       req.IssuerURL,
		ClientID:        req.ClientID,
		RedirectURL:     req.RedirectURL,
		DefaultRole:     req.DefaultRole,
		AutoCreateUsers: req.AutoCreateUsers,
		GroupsClaim:     req.GroupsClaim,
		AdminGroup:      req.AdminGroup,
		OperatorGroup:   req.OperatorGroup,
	}
	if err := s.saveOIDCConfig(r.Context(), rec, req.ClientSecret); err != nil {
		status := http.StatusBadRequest
		if strings.Contains(err.Error(), "encrypt client secret") {
			status = http.StatusInternalServerError
		}
		writeError(w, status, err.Error())
		return
	}
	s.authSvc.RecordAudit(r.Context(), actor, "oidc.update", "oidc_config", "default", "success", map[string]any{
		"enabled":        req.Enabled,
		"issuer_url":     strings.TrimRight(strings.TrimSpace(req.IssuerURL), "/"),
		"groups_claim":   req.GroupsClaim,
		"admin_group":    req.AdminGroup,
		"operator_group": req.OperatorGroup,
	})
	updated, _ := s.loadOIDCConfig(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{"oidc": updated})
}

func extractOIDCGroups(raw map[string]any, claimName string) []string {
	if raw == nil {
		return nil
	}
	key := strings.TrimSpace(claimName)
	if key == "" {
		key = "groups"
	}
	val, ok := raw[key]
	if !ok || val == nil {
		return nil
	}
	switch v := val.(type) {
	case []any:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				out = append(out, strings.TrimSpace(s))
			}
		}
		return out
	case []string:
		out := make([]string, 0, len(v))
		for _, s := range v {
			if strings.TrimSpace(s) != "" {
				out = append(out, strings.TrimSpace(s))
			}
		}
		return out
	case string:
		if strings.TrimSpace(v) != "" {
			return []string{strings.TrimSpace(v)}
		}
	}
	return nil
}

func resolveOIDCRole(cfg *oidcConfigRecord, groups []string) auth.Role {
	role := cfg.DefaultRole
	if auth.RoleLevel(role) == 0 {
		role = auth.RoleViewer
	}
	adminGrp := strings.TrimSpace(cfg.AdminGroup)
	opGrp := strings.TrimSpace(cfg.OperatorGroup)
	for _, g := range groups {
		if adminGrp != "" && g == adminGrp {
			return auth.RoleAdmin
		}
	}
	for _, g := range groups {
		if opGrp != "" && g == opGrp {
			return auth.RoleOperator
		}
	}
	return role
}

func (s *Server) oidcHTTPClient() *http.Client {
	if s.oidcTransport != nil {
		return &http.Client{Transport: s.oidcTransport, Timeout: 10 * time.Second}
	}
	return outbound.NewSafeClient(10 * time.Second)
}

func (s *Server) fetchOIDCDiscovery(ctx context.Context, issuer string) (*oidcDiscovery, error) {
	if err := validateOIDCIssuerURL(issuer); err != nil {
		return nil, err
	}
	normIssuer := strings.TrimRight(strings.TrimSpace(issuer), "/")
	discURL := normIssuer + "/.well-known/openid-configuration"
	if s.oidcTransport == nil {
		if err := outbound.Check(discURL); err != nil {
			return nil, fmt.Errorf("OIDC issuer blocked by SSRF policy: %w", err)
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, discURL, nil)
	if err != nil {
		return nil, err
	}
	client := s.oidcHTTPClient()
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("OIDC discovery HTTP %d", resp.StatusCode)
	}
	var d oidcDiscovery
	if err := json.NewDecoder(resp.Body).Decode(&d); err != nil {
		return nil, err
	}
	if strings.TrimRight(strings.TrimSpace(d.Issuer), "/") != normIssuer {
		return nil, fmt.Errorf("OIDC discovery issuer mismatch: got %q, expected %q", d.Issuer, normIssuer)
	}
	if d.AuthorizationEndpoint == "" || d.TokenEndpoint == "" {
		return nil, fmt.Errorf("incomplete OIDC discovery metadata")
	}
	return &d, nil
}

func (s *Server) handleOIDCLogin(w http.ResponseWriter, r *http.Request) {
	cfg, err := s.loadOIDCConfig(r.Context())
	if err != nil || !cfg.Enabled || cfg.IssuerURL == "" || cfg.ClientID == "" {
		writeError(w, http.StatusBadRequest, "OIDC SSO is not enabled or configured")
		return
	}
	if err := validateOIDCRedirectURL(cfg.RedirectURL); err != nil {
		writeError(w, http.StatusBadRequest, "OIDC redirect_url is not configured validly: "+err.Error())
		return
	}
	disc, err := s.fetchOIDCDiscovery(r.Context(), cfg.IssuerURL)
	if err != nil {
		writeError(w, http.StatusBadGateway, "OIDC discovery failed: "+err.Error())
		return
	}

	state, err := crypto.RandomHex(16)
	if err != nil || state == "" {
		writeError(w, http.StatusInternalServerError, "failed to generate OIDC state")
		return
	}
	verifier, err := crypto.RandomHex(32)
	if err != nil || verifier == "" {
		writeError(w, http.StatusInternalServerError, "failed to generate PKCE verifier")
		return
	}
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])

	redirectURL := strings.TrimSpace(cfg.RedirectURL)

	// Store only state + PKCE verifier in an encrypted short-lived HttpOnly cookie (never redirect_uri).
	cookieBlob, _ := json.Marshal(map[string]string{
		"state":    state,
		"verifier": verifier,
	})
	encCookie, err := s.vault.Encrypt(cookieBlob)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to seal OIDC state")
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     "incuscenter_oidc",
		Value:    encCookie,
		Path:     "/api/v1/auth/oidc/",
		HttpOnly: true,
		Secure:   s.authSvc.CookieSecure(),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   300,
	})

	scope := "openid profile email"
	if strings.TrimSpace(cfg.AdminGroup) != "" || strings.TrimSpace(cfg.OperatorGroup) != "" {
		scope = "openid profile email groups"
	}
	q := url.Values{
		"client_id":             {cfg.ClientID},
		"response_type":         {"code"},
		"scope":                 {scope},
		"redirect_uri":          {redirectURL},
		"state":                 {state},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
	}
	http.Redirect(w, r, disc.AuthorizationEndpoint+"?"+q.Encode(), http.StatusFound)
}

func (s *Server) handleOIDCCallback(w http.ResponseWriter, r *http.Request) {
	epoch := s.controlEpoch()
	cfg, err := s.loadOIDCConfig(r.Context())
	if err != nil || !cfg.Enabled {
		http.Error(w, "OIDC is disabled", http.StatusBadRequest)
		return
	}
	if err := validateOIDCRedirectURL(cfg.RedirectURL); err != nil {
		http.Error(w, "OIDC redirect_url is not configured validly", http.StatusBadRequest)
		return
	}
	c, err := r.Cookie("incuscenter_oidc")
	if err != nil {
		http.Error(w, "Missing OIDC state cookie", http.StatusBadRequest)
		return
	}
	// Clear one-time state cookie with matching Secure and SameSite attributes.
	http.SetCookie(w, &http.Cookie{
		Name:     "incuscenter_oidc",
		Value:    "",
		Path:     "/api/v1/auth/oidc/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   s.authSvc.CookieSecure(),
		SameSite: http.SameSiteLaxMode,
	})

	plain, err := s.vault.Decrypt(c.Value)
	if err != nil {
		http.Error(w, "Invalid OIDC state cookie", http.StatusBadRequest)
		return
	}
	var st map[string]string
	if err := json.Unmarshal(plain, &st); err != nil {
		http.Error(w, "Malformed OIDC state", http.StatusBadRequest)
		return
	}
	if r.URL.Query().Get("state") != st["state"] {
		http.Error(w, "OIDC state mismatch", http.StatusBadRequest)
		return
	}
	code := r.URL.Query().Get("code")
	if code == "" {
		http.Error(w, "Missing authorization code: "+r.URL.Query().Get("error_description"), http.StatusBadRequest)
		return
	}

	disc, err := s.fetchOIDCDiscovery(r.Context(), cfg.IssuerURL)
	if err != nil {
		http.Error(w, "OIDC discovery failed: "+err.Error(), http.StatusBadGateway)
		return
	}

	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {strings.TrimSpace(cfg.RedirectURL)},
		"client_id":     {cfg.ClientID},
		"code_verifier": {st["verifier"]},
	}
	if cfg.encryptedSecret != "" {
		if secBytes, dErr := s.vault.Decrypt(cfg.encryptedSecret); dErr == nil {
			form.Set("client_secret", string(secBytes))
		}
	}

	if s.oidcTransport == nil {
		if err := outbound.Check(disc.TokenEndpoint); err != nil {
			http.Error(w, "OIDC token endpoint blocked by SSRF policy", http.StatusBadRequest)
			return
		}
		if disc.UserinfoEndpoint != "" {
			if err := outbound.Check(disc.UserinfoEndpoint); err != nil {
				http.Error(w, "OIDC userinfo endpoint blocked by SSRF policy", http.StatusBadRequest)
				return
			}
		}
	}

	client := s.oidcHTTPClient()
	tResp, err := client.PostForm(disc.TokenEndpoint, form)
	if err != nil {
		http.Error(w, "Token exchange failed: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer tResp.Body.Close()
	tRaw, _ := io.ReadAll(tResp.Body)
	if tResp.StatusCode != http.StatusOK {
		http.Error(w, fmt.Sprintf("OIDC token error (%d): %s", tResp.StatusCode, string(tRaw)), http.StatusBadGateway)
		return
	}
	var tokenRes struct {
		AccessToken string `json:"access_token"`
	}
	_ = json.Unmarshal(tRaw, &tokenRes)
	if tokenRes.AccessToken == "" || disc.UserinfoEndpoint == "" {
		http.Error(w, "OIDC provider did not return an access_token or userinfo_endpoint", http.StatusBadGateway)
		return
	}

	uReq, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, disc.UserinfoEndpoint, nil)
	uReq.Header.Set("Authorization", "Bearer "+tokenRes.AccessToken)
	uResp, err := client.Do(uReq)
	if err != nil {
		http.Error(w, "Userinfo request failed: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer uResp.Body.Close()
	uRaw, err := io.ReadAll(io.LimitReader(uResp.Body, 1<<20))
	if err != nil {
		http.Error(w, "Userinfo read failed: "+err.Error(), http.StatusBadGateway)
		return
	}
	var claims struct {
		Sub               string `json:"sub"`
		PreferredUsername string `json:"preferred_username"`
		Email             string `json:"email"`
		Name              string `json:"name"`
	}
	if err := json.Unmarshal(uRaw, &claims); err != nil {
		http.Error(w, "Invalid userinfo JSON", http.StatusBadGateway)
		return
	}
	var rawClaims map[string]any
	_ = json.Unmarshal(uRaw, &rawClaims)
	groups := extractOIDCGroups(rawClaims, cfg.GroupsClaim)
	resolvedRole := resolveOIDCRole(cfg, groups)
	groupSyncEnabled := strings.TrimSpace(cfg.AdminGroup) != "" || strings.TrimSpace(cfg.OperatorGroup) != ""
	sub := strings.TrimSpace(claims.Sub)
	if sub == "" {
		http.Error(w, "OIDC userinfo missing required sub claim", http.StatusBadRequest)
		return
	}
	username := strings.ToLower(strings.TrimSpace(claims.PreferredUsername))
	if username == "" {
		username = strings.ToLower(strings.TrimSpace(claims.Email))
	}
	if username == "" {
		username = strings.ToLower(sub)
	}

	if !s.ownsControlTerm(r.Context(), epoch) {
		writeError(w, 503, "leadership changed during login")
		return
	}
	// Strictly match existing users by OIDC sub — NEVER silently hijack a local account (e.g. "admin") via preferred_username!
	user, err := s.authSvc.GetUserByOIDCSub(r.Context(), sub)
	if err != nil {
		if existingLocal, lErr := s.authSvc.GetUserByUsername(r.Context(), username); lErr == nil && existingLocal != nil {
			s.authSvc.RecordAudit(r.Context(), nil, "auth.oidc.login", "user", username, "denied", map[string]string{"reason": "local account not bound to OIDC sub"})
			http.Error(w, "Local account "+username+" is not linked to this OIDC subject; refusing implicit takeover.", http.StatusForbidden)
			return
		}
		if !cfg.AutoCreateUsers {
			s.authSvc.RecordAudit(r.Context(), nil, "auth.oidc.login", "user", username, "denied", map[string]string{"reason": "user not pre-provisioned"})
			http.Error(w, "Account "+username+" is not registered in IncusCenter (ask an admin to create it or enable OIDC auto-provisioning).", http.StatusForbidden)
			return
		}
		randPass, rErr := crypto.RandomHex(24)
		if rErr != nil {
			http.Error(w, "Failed to generate random password", http.StatusInternalServerError)
			return
		}
		disp := claims.Name
		if disp == "" {
			disp = username
		}
		user, err = s.authSvc.CreateUser(r.Context(), username, disp, randPass, resolvedRole)
		if err != nil {
			http.Error(w, "Failed to provision OIDC user: "+err.Error(), http.StatusInternalServerError)
			return
		}
		if err := s.authSvc.SetUserOIDCSub(r.Context(), user.ID, sub); err != nil {
			http.Error(w, "Failed to bind OIDC subject: "+err.Error(), http.StatusInternalServerError)
			return
		}
	} else if groupSyncEnabled && user.Role != resolvedRole {
		if updated, uErr := s.authSvc.SyncUserRole(r.Context(), user.ID, resolvedRole); uErr == nil && updated != nil {
			user = updated
		}
	}
	if !user.IsActive {
		http.Error(w, "Account is disabled", http.StatusForbidden)
		return
	}

	if !s.ownsControlTerm(r.Context(), epoch) {
		writeError(w, 503, "leadership changed during login")
		return
	}
	token, _, err := s.authSvc.IssueSession(r.Context(), user, s.clientIP(r), r.UserAgent())
	if err != nil {
		http.Error(w, "Failed to issue session: "+err.Error(), http.StatusForbidden)
		return
	}
	s.authSvc.SetSessionCookie(w, token)
	s.authSvc.RecordAudit(r.Context(), user, "auth.oidc.login", "user", user.Username, "success", map[string]string{"provider": cfg.ProviderName})
	http.Redirect(w, r, "/", http.StatusFound)
}
