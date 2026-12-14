package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"
)

// Защита базы паролем.
//
// Режим "dpapi": как раньше, секреты зашифрованы Windows и открываются только
// этим пользователем на этом компьютере.
// Режим "vault": весь файл hosts.json зашифрован ключом из пароля (Argon2id +
// AES-256-GCM). Такой файл можно открыть на любом компьютере, зная пароль;
// он же служит бекапом, в том числе для Telegram.

const vaultFormat = "amethyst-vault"

type kdfParams struct {
	Alg     string `json:"alg"`
	Salt    string `json:"salt"`
	Time    uint32 `json:"time"`
	Memory  uint32 `json:"memory"` // КиБ
	Threads uint8  `json:"threads"`
}

type vaultEnvelope struct {
	Format string    `json:"format"`
	V      int       `json:"v"`
	KDF    kdfParams `json:"kdf"`
	Nonce  string    `json:"nonce"`
	Data   string    `json:"data"`
}

func newKDF() kdfParams {
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	return kdfParams{Alg: "argon2id", Salt: base64.StdEncoding.EncodeToString(salt), Time: 3, Memory: 64 * 1024, Threads: 4}
}

func (k kdfParams) derive(password string) ([]byte, error) {
	if k.Alg != "argon2id" {
		return nil, errors.New("неизвестный формат бекапа")
	}
	salt, err := base64.StdEncoding.DecodeString(k.Salt)
	if err != nil || len(salt) < 8 {
		return nil, errors.New("повреждённый файл базы")
	}
	return argon2.IDKey([]byte(password), salt, k.Time, k.Memory, k.Threads, 32), nil
}

func gcmFor(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func sealWith(key, plain []byte) (nonce, data []byte, err error) {
	g, err := gcmFor(key)
	if err != nil {
		return nil, nil, err
	}
	nonce = make([]byte, g.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, nil, err
	}
	return nonce, g.Seal(nil, nonce, plain, nil), nil
}

func openWith(key, nonce, data []byte) ([]byte, error) {
	g, err := gcmFor(key)
	if err != nil {
		return nil, err
	}
	if len(nonce) != g.NonceSize() {
		return nil, errors.New("повреждённый файл базы")
	}
	return g.Open(nil, nonce, data, nil)
}

func parseEnvelope(b []byte) (*vaultEnvelope, bool) {
	var env vaultEnvelope
	if json.Unmarshal(b, &env) != nil || env.Format != vaultFormat {
		return nil, false
	}
	return &env, true
}

// decryptEnvelope открывает зашифрованную базу паролем или готовым ключом.
func decryptEnvelope(env *vaultEnvelope, password string, key []byte) (fileData, []byte, error) {
	var err error
	if key == nil {
		if key, err = env.KDF.derive(password); err != nil {
			return fileData{}, nil, err
		}
	}
	nonce, err1 := base64.StdEncoding.DecodeString(env.Nonce)
	data, err2 := base64.StdEncoding.DecodeString(env.Data)
	if err1 != nil || err2 != nil {
		return fileData{}, nil, errors.New("повреждённый файл базы")
	}
	plain, err := openWith(key, nonce, data)
	if err != nil {
		return fileData{}, nil, errors.New("неверный пароль")
	}
	fd := fileData{Settings: defaultSettings()}
	if err := json.Unmarshal(plain, &fd); err != nil {
		return fileData{}, nil, errors.New("повреждённый файл базы")
	}
	return fd, key, nil
}

func encryptEnvelope(fd fileData, kdf kdfParams, key []byte) ([]byte, error) {
	plain, err := json.Marshal(fd)
	if err != nil {
		return nil, err
	}
	nonce, data, err := sealWith(key, plain)
	if err != nil {
		return nil, err
	}
	return json.MarshalIndent(vaultEnvelope{
		Format: vaultFormat, V: 1, KDF: kdf,
		Nonce: base64.StdEncoding.EncodeToString(nonce), Data: base64.StdEncoding.EncodeToString(data),
	}, "", "  ")
}

// ---------- ключ секретов в памяти ----------

const vaultSecretPrefix = "vault:"

var (
	vkMu     sync.RWMutex
	vaultKey []byte // nil в режиме dpapi
)

func setVaultKey(k []byte) {
	vkMu.Lock()
	vaultKey = k
	vkMu.Unlock()
}

func currentVaultKey() []byte {
	vkMu.RLock()
	defer vkMu.RUnlock()
	return vaultKey
}

// encSecret шифрует пароль/ключ хоста текущим способом базы.
func encSecret(plain string) (string, error) {
	if plain == "" {
		return "", nil
	}
	if key := currentVaultKey(); key != nil {
		nonce, data, err := sealWith(key, []byte(plain))
		if err != nil {
			return "", err
		}
		return vaultSecretPrefix + base64.StdEncoding.EncodeToString(append(nonce, data...)), nil
	}
	enc, err := protect([]byte(plain))
	if err != nil {
		return "", err
	}
	return secretPrefix + base64.StdEncoding.EncodeToString(enc), nil
}

func decSecret(stored string) (string, error) {
	switch {
	case stored == "":
		return "", nil
	case strings.HasPrefix(stored, vaultSecretPrefix):
		key := currentVaultKey()
		if key == nil {
			return "", errors.New("база заблокирована")
		}
		raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(stored, vaultSecretPrefix))
		if err != nil || len(raw) < 12 {
			return "", errors.New("повреждённый секрет")
		}
		plain, err := openWith(key, raw[:12], raw[12:])
		if err != nil {
			return "", errors.New("секрет зашифрован другим паролем")
		}
		return string(plain), nil
	case strings.HasPrefix(stored, secretPrefix):
		raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(stored, secretPrefix))
		if err != nil {
			return "", err
		}
		plain, err := unprotect(raw)
		if err != nil {
			return "", err
		}
		return string(plain), nil
	}
	return "", errors.New("секрет зашифрован на другом компьютере или в другой ОС")
}

// ---------- «запомнить пароль на этом компьютере» ----------

type rememberFile struct {
	Salt string `json:"salt"` // ключ подходит только к базе с этой солью
	Key  string `json:"key"`  // ключ, защищённый Windows (DPAPI)
}

func rememberPath() string { return filepath.Join(configDir(), "vault.remember") }

func saveRemember(kdf kdfParams, key []byte) error {
	enc, err := protect(key)
	if err != nil {
		return err
	}
	b, _ := json.Marshal(rememberFile{Salt: kdf.Salt, Key: base64.StdEncoding.EncodeToString(enc)})
	return os.WriteFile(rememberPath(), b, 0o600)
}

func loadRemember(kdf kdfParams) []byte {
	b, err := os.ReadFile(rememberPath())
	if err != nil {
		return nil
	}
	var rf rememberFile
	if json.Unmarshal(b, &rf) != nil || rf.Salt != kdf.Salt {
		return nil
	}
	raw, err := base64.StdEncoding.DecodeString(rf.Key)
	if err != nil {
		return nil
	}
	key, err := unprotect(raw)
	if err != nil {
		return nil
	}
	return key
}

func forgetRemember() { _ = os.Remove(rememberPath()) }

// ---------- операции хранилища ----------

type VaultStatus struct {
	Mode       string `json:"mode"` // "dpapi" | "vault"
	Locked     bool   `json:"locked"`
	Remembered bool   `json:"remembered"`
	Hosts      int    `json:"hosts"`
}

func (s *Store) Status() VaultStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := os.Stat(rememberPath())
	return VaultStatus{Mode: s.mode, Locked: s.locked, Remembered: s.mode == "vault" && err == nil, Hosts: len(s.hosts)}
}

func checkPassword(pw string) error {
	if len([]rune(pw)) < 8 {
		return errors.New("пароль должен быть не короче 8 символов")
	}
	return nil
}

// Unlock открывает зашифрованную базу при запуске.
func (s *Store) Unlock(password string, remember bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.locked || s.env == nil {
		return nil
	}
	fd, key, err := decryptEnvelope(s.env, password, nil)
	if err != nil {
		return err
	}
	s.applyUnlockedLocked(fd, s.env.KDF, key)
	if remember {
		_ = saveRemember(s.kdf, key)
	} else {
		forgetRemember()
	}
	return nil
}

func (s *Store) applyUnlockedLocked(fd fileData, kdf kdfParams, key []byte) {
	setVaultKey(key)
	s.mode, s.locked, s.kdf, s.key, s.env = "vault", false, kdf, key, nil
	s.hosts = fd.Hosts
	s.settings = fd.Settings.normalize()
	s.history, s.histIdx = fd.History, nil
}

// transformSecretsLocked перешифровывает все секреты: сначала всё
// расшифровывается старым способом, затем шифруется новым.
func (s *Store) transformSecretsLocked(newKey []byte) error {
	type slot struct{ dst *string }
	var slots []slot
	for _, h := range s.hosts {
		slots = append(slots, slot{&h.Password}, slot{&h.KeyData}, slot{&h.Passphrase})
	}
	slots = append(slots, slot{&s.settings.Telegram.Token})
	plains := make([]string, len(slots))
	for i, sl := range slots {
		p, err := decSecret(*sl.dst)
		if err != nil {
			return errors.New("не удалось расшифровать сохранённые пароли: " + err.Error())
		}
		plains[i] = p
	}
	old := currentVaultKey()
	setVaultKey(newKey)
	enc := make([]string, len(slots))
	for i, p := range plains {
		e, err := encSecret(p)
		if err != nil {
			setVaultKey(old)
			return err
		}
		enc[i] = e
	}
	for i, sl := range slots {
		*sl.dst = enc[i]
	}
	return nil
}

// EnablePassword переводит базу на защиту паролем.
func (s *Store) EnablePassword(password string, remember bool) error {
	if err := checkPassword(password); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.locked {
		return errors.New("база заблокирована")
	}
	kdf := newKDF()
	key, err := kdf.derive(password)
	if err != nil {
		return err
	}
	_ = s.backupFileLocked("before-password")
	if err := s.transformSecretsLocked(key); err != nil {
		return err
	}
	s.mode, s.kdf, s.key = "vault", kdf, key
	if err := s.saveLocked(); err != nil {
		return err
	}
	if remember {
		_ = saveRemember(kdf, key)
	} else {
		forgetRemember()
	}
	return nil
}

// ChangePassword меняет пароль базы.
func (s *Store) ChangePassword(oldPw, newPw string, remember bool) error {
	if err := checkPassword(newPw); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.mode != "vault" || s.locked {
		return errors.New("база не защищена паролем")
	}
	if k, err := s.kdf.derive(oldPw); err != nil || string(k) != string(s.key) {
		return errors.New("неверный текущий пароль")
	}
	kdf := newKDF()
	key, err := kdf.derive(newPw)
	if err != nil {
		return err
	}
	if err := s.transformSecretsLocked(key); err != nil {
		return err
	}
	s.kdf, s.key = kdf, key
	if err := s.saveLocked(); err != nil {
		return err
	}
	if remember {
		_ = saveRemember(kdf, key)
	} else {
		forgetRemember()
	}
	return nil
}

// DisablePassword возвращает обычную защиту Windows.
func (s *Store) DisablePassword(password string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.mode != "vault" || s.locked {
		return errors.New("база не защищена паролем")
	}
	if k, err := s.kdf.derive(password); err != nil || string(k) != string(s.key) {
		return errors.New("неверный пароль")
	}
	if err := s.transformSecretsLocked(nil); err != nil {
		return err
	}
	s.mode, s.key = "dpapi", nil
	forgetRemember()
	return s.saveLocked()
}

// BackupBytes: зашифрованная копия базы для отправки или сохранения.
func (s *Store) BackupBytes() ([]byte, int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.mode != "vault" || s.locked {
		return nil, 0, errors.New("бекап доступен только для базы с паролем")
	}
	b, err := encryptEnvelope(fileData{Version: 1, Hosts: s.hosts, Settings: s.settings, History: s.history}, s.kdf, s.key)
	return b, len(s.hosts), err
}

// Restore заменяет базу содержимым бекапа (файл .amethyst + пароль).
func (s *Store) Restore(data []byte, password string, remember bool) (int, error) {
	env, ok := parseEnvelope(data)
	if !ok {
		return 0, errors.New("это не бекап Amethyst SSH")
	}
	fd, key, err := decryptEnvelope(env, password, nil)
	if err != nil {
		return 0, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.backupFileLocked("before-restore")
	s.applyUnlockedLocked(fd, env.KDF, key)
	if err := s.saveLocked(); err != nil {
		return 0, err
	}
	if remember {
		_ = saveRemember(env.KDF, key)
	} else {
		forgetRemember()
	}
	return len(s.hosts), nil
}

// backupFileLocked оставляет копию текущего файла перед опасной операцией.
func (s *Store) backupFileLocked(tag string) error {
	b, err := os.ReadFile(s.path)
	if err != nil {
		return err
	}
	return os.WriteFile(s.path+"."+tag+"-"+time.Now().Format("20060102-150405"), b, 0o600)
}
