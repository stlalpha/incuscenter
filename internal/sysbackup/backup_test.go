package sysbackup

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"incuscenter/internal/crypto"
	"incuscenter/internal/db"
)

func TestCreateCompressedSnapshotAndLocalRetention(t *testing.T) {
	tmpDir := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmpDir, "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer sqlDB.Close()

	vault, err := crypto.NewVault([]byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatalf("vault: %v", err)
	}

	mgr := NewManager(sqlDB, vault)
	backupDir := filepath.Join(tmpDir, "backups")

	_, err = mgr.SaveConfig(context.Background(), Config{
		Enabled:         true,
		DestinationType: "local",
		IntervalHours:   24,
		KeepLast:        2,
		LocalPath:       backupDir,
	}, "")
	if err != nil {
		t.Fatalf("save config: %v", err)
	}

	path, size, err := mgr.RunScheduledBackup(context.Background())
	if err != nil {
		t.Fatalf("run backup: %v", err)
	}
	if size == 0 {
		t.Fatalf("expected non-zero backup size")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("backup file missing at %s: %v", path, err)
	}

	cfg, err := mgr.GetConfig(context.Background())
	if err != nil {
		t.Fatalf("get config: %v", err)
	}
	if cfg.LastStatus != "succeeded" || cfg.LastSizeBytes != size {
		t.Fatalf("unexpected backup status: %+v", cfg)
	}
}

func TestSSHBackupCommandQuotingAndHostKeyPinning(t *testing.T) {
	// 1. POSIX single-quoting neutralizes shell metacharacters like $(id) and backticks.
	cmd, _, err := buildSSHCommand("/var/backups/$(id)`whoami`", "incuscenter-backup-20260101.db.gz", 5)
	if err != nil {
		t.Fatalf("buildSSHCommand failed: %v", err)
	}
	if cmd == "" || cmd[0] != 'm' {
		t.Fatalf("unexpected command: %s", cmd)
	}
	// Must NOT double-quote remote paths (which would execute $(id) in POSIX sh).
	if want := "'/var/backups/$(id)`whoami`'"; !contains(cmd, want) {
		t.Fatalf("expected single-quoted path %s in cmd %s", want, cmd)
	}

	// 2. Reject control characters / path traversal in filename or dir.
	if _, _, err := buildSSHCommand("/var/backups\nrm -rf /", "ok.db.gz", 1); err == nil {
		t.Fatalf("expected newline in remoteDir to be rejected")
	}
	if _, _, err := buildSSHCommand("/var/backups", "../evil.db.gz", 1); err == nil {
		t.Fatalf("expected path traversal filename to be rejected")
	}

	// 3. Require explicit host key pin or known_hosts (no InsecureIgnoreHostKey).
	t.Setenv("INCUSCENTER_SSH_KNOWN_HOSTS", "")
	if _, err := buildSSHHostKeyCallback(""); err == nil {
		t.Fatalf("expected missing sftp_host_key to be rejected")
	}
	if _, err := buildSSHHostKeyCallback("not-a-valid-key"); err == nil {
		t.Fatalf("expected invalid sftp_host_key to be rejected")
	}
	if _, err := buildSSHHostKeyCallback("SHA256:abcdef1234567890"); err != nil {
		t.Fatalf("expected SHA256 fingerprint pin to be accepted: %v", err)
	}
}

func TestScheduledBackupFailsOnVaultDecryptError(t *testing.T) {
	tmpDir := t.TempDir()
	sqlDB, err := db.Open(filepath.Join(tmpDir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()

	vault1, _ := crypto.NewVault([]byte("0123456789abcdef0123456789abcdef"))
	vault2, _ := crypto.NewVault([]byte("fedcba9876543210fedcba9876543210"))

	mgr1 := NewManager(sqlDB, vault1)
	if _, err := mgr1.SaveConfig(context.Background(), Config{
		Enabled:         true,
		DestinationType: "local",
		LocalPath:       filepath.Join(tmpDir, "b"),
	}, "super-secret-key"); err != nil {
		t.Fatal(err)
	}

	// Running with wrong master key MUST fail rather than silently swallowing decrypt error.
	mgr2 := NewManager(sqlDB, vault2)
	if _, _, err := mgr2.RunScheduledBackup(context.Background()); err == nil {
		t.Fatalf("expected RunScheduledBackup to fail when vault decryption fails")
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
