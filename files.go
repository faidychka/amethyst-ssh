package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	goruntime "runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// Файловый менеджер (вкладка Transfer): локальный диск и серверы по SFTP
// за одним интерфейсом, плюс очередь передач с прогрессом.

type FileEntry struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Dir    bool   `json:"dir"`
	Link   bool   `json:"link"`
	Size   int64  `json:"size"`
	Mtime  int64  `json:"mtime"`
	Mode   string `json:"mode"`
	Owner  string `json:"owner"`
	Hidden bool   `json:"hidden"`
}

type Crumb struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

type DirListing struct {
	Path    string      `json:"path"`
	Parent  string      `json:"parent"`
	HasUp   bool        `json:"hasUp"`
	Crumbs  []Crumb     `json:"crumbs"`
	Entries []FileEntry `json:"entries"`
}

type FSInfo struct {
	ID    string `json:"id"`
	Home  string `json:"home"`
	Local bool   `json:"local"`
	Title string `json:"title"`
}

type fsys interface {
	list(p string) ([]FileEntry, error)
	stat(p string) (FileEntry, error)
	open(p string) (io.ReadCloser, error)
	create(p string) (io.WriteCloser, error)
	mkdirAll(p string) error
	rename(from, to string) error
	removeAll(p string) error
	chtimes(p string, t time.Time) error
	join(dir, name string) string
	parent(p string) (string, bool)
	base(p string) string
	crumbs(p string) []Crumb
	home() string
	local() bool
	close()
}

// ---------- локальный диск ----------

type localFS struct{}

func (localFS) local() bool { return true }
func (localFS) close()      {}

func (localFS) home() string {
	if h, err := os.UserHomeDir(); err == nil {
		return h
	}
	return string(filepath.Separator)
}

func localEntry(dir, name string, fi os.FileInfo) FileEntry {
	full := filepath.Join(dir, name)
	e := FileEntry{
		Name: name, Path: full, Dir: fi.IsDir(), Size: fi.Size(), Mtime: fi.ModTime().Unix(),
		Mode: fi.Mode().Perm().String(), Hidden: isHiddenLocal(name, fi),
	}
	if fi.Mode()&os.ModeSymlink != 0 {
		e.Link = true
		if t, err := os.Stat(full); err == nil {
			e.Dir = t.IsDir()
		}
	}
	if e.Dir {
		e.Size = 0
	}
	return e
}

func (localFS) list(p string) ([]FileEntry, error) {
	if p == "" && goruntime.GOOS == "windows" {
		return windowsDrives(), nil
	}
	des, err := os.ReadDir(p)
	if err != nil {
		return nil, err
	}
	out := make([]FileEntry, 0, len(des))
	for _, d := range des {
		fi, err := d.Info()
		if err != nil {
			continue
		}
		out = append(out, localEntry(p, d.Name(), fi))
	}
	return out, nil
}

func windowsDrives() []FileEntry {
	var out []FileEntry
	for c := 'A'; c <= 'Z'; c++ {
		root := string(c) + `:\`
		if _, err := os.Stat(root); err == nil {
			out = append(out, FileEntry{Name: string(c) + ":", Path: root, Dir: true})
		}
	}
	return out
}

func (localFS) stat(p string) (FileEntry, error) {
	fi, err := os.Lstat(p)
	if err != nil {
		return FileEntry{}, err
	}
	return localEntry(filepath.Dir(p), filepath.Base(p), fi), nil
}

func (localFS) open(p string) (io.ReadCloser, error)    { return os.Open(p) }
func (localFS) create(p string) (io.WriteCloser, error) { return os.Create(p) }
func (localFS) mkdirAll(p string) error                 { return os.MkdirAll(p, 0o755) }
func (localFS) rename(a, b string) error                { return os.Rename(a, b) }
func (localFS) removeAll(p string) error                { return os.RemoveAll(p) }
func (localFS) chtimes(p string, t time.Time) error     { return os.Chtimes(p, t, t) }
func (localFS) base(p string) string                    { return filepath.Base(p) }

func (localFS) join(dir, name string) string {
	if dir == "" {
		return name + string(filepath.Separator)
	}
	return filepath.Join(dir, name)
}

func (localFS) parent(p string) (string, bool) {
	if p == "" {
		return "", false
	}
	clean := filepath.Clean(p)
	par := filepath.Dir(clean)
	if par == clean { // корень диска
		if goruntime.GOOS == "windows" {
			return "", true // список дисков
		}
		return "", false
	}
	return par, true
}

func (localFS) crumbs(p string) []Crumb {
	var out []Crumb
	if goruntime.GOOS == "windows" {
		out = append(out, Crumb{Name: "Компьютер", Path: ""})
		if p == "" {
			return out
		}
		vol := filepath.VolumeName(p)
		out = append(out, Crumb{Name: vol, Path: vol + `\`})
		cur := vol + `\`
		for _, part := range strings.Split(strings.TrimPrefix(filepath.Clean(p), vol), `\`) {
			if part == "" {
				continue
			}
			cur = filepath.Join(cur, part)
			out = append(out, Crumb{Name: part, Path: cur})
		}
		return out
	}
	out = append(out, Crumb{Name: "/", Path: "/"})
	cur := "/"
	for _, part := range strings.Split(filepath.Clean(p), "/") {
		if part == "" {
			continue
		}
		cur = filepath.Join(cur, part)
		out = append(out, Crumb{Name: part, Path: cur})
	}
	return out
}

// ---------- сервер по SFTP ----------

type remoteFS struct {
	ssh    *ssh.Client
	c      *sftp.Client
	wd     string
	once   sync.Once
	shared bool // SSH-соединение принадлежит вкладке терминала: его не закрываем
}

func (r *remoteFS) local() bool  { return false }
func (r *remoteFS) home() string { return r.wd }
func (r *remoteFS) close() {
	r.once.Do(func() {
		r.c.Close()
		if !r.shared {
			r.ssh.Close()
		}
	})
}

func remoteEntry(dir, name string, fi os.FileInfo) FileEntry {
	e := FileEntry{
		Name: name, Path: path.Join(dir, name), Dir: fi.IsDir(), Size: fi.Size(), Mtime: fi.ModTime().Unix(),
		Mode: fi.Mode().String(), Hidden: strings.HasPrefix(name, "."),
	}
	if st, ok := fi.Sys().(*sftp.FileStat); ok {
		if st.UID == 0 {
			e.Owner = "root"
		} else {
			e.Owner = strconv.FormatUint(uint64(st.UID), 10)
		}
	}
	if fi.Mode()&os.ModeSymlink != 0 {
		e.Link = true
	}
	if e.Dir {
		e.Size = 0
	}
	return e
}

func (r *remoteFS) list(p string) ([]FileEntry, error) {
	fis, err := r.c.ReadDir(p)
	if err != nil {
		return nil, err
	}
	out := make([]FileEntry, 0, len(fis))
	for _, fi := range fis {
		e := remoteEntry(p, fi.Name(), fi)
		if e.Link { // ссылка на папку должна открываться как папка
			if t, err := r.c.Stat(e.Path); err == nil && t.IsDir() {
				e.Dir, e.Size = true, 0
			}
		}
		out = append(out, e)
	}
	return out, nil
}

func (r *remoteFS) stat(p string) (FileEntry, error) {
	fi, err := r.c.Stat(p)
	if err != nil {
		return FileEntry{}, err
	}
	return remoteEntry(path.Dir(p), path.Base(p), fi), nil
}

func (r *remoteFS) open(p string) (io.ReadCloser, error)    { return r.c.Open(p) }
func (r *remoteFS) create(p string) (io.WriteCloser, error) { return r.c.Create(p) }
func (r *remoteFS) mkdirAll(p string) error                 { return r.c.MkdirAll(p) }
func (r *remoteFS) rename(a, b string) error                { return r.c.Rename(a, b) }
func (r *remoteFS) removeAll(p string) error                { return r.c.RemoveAll(p) }
func (r *remoteFS) chtimes(p string, t time.Time) error     { return r.c.Chtimes(p, t, t) }
func (r *remoteFS) join(dir, name string) string            { return path.Join(dir, name) }
func (r *remoteFS) base(p string) string                    { return path.Base(p) }

func (r *remoteFS) parent(p string) (string, bool) {
	clean := path.Clean(p)
	if clean == "/" {
		return "", false
	}
	return path.Dir(clean), true
}

func (r *remoteFS) crumbs(p string) []Crumb {
	out := []Crumb{{Name: "/", Path: "/"}}
	cur := "/"
	for _, part := range strings.Split(path.Clean(p), "/") {
		if part == "" {
			continue
		}
		cur = path.Join(cur, part)
		out = append(out, Crumb{Name: part, Path: cur})
	}
	return out
}

// ---------- менеджер ----------

type Files struct {
	mu     sync.Mutex
	ctx    context.Context
	fss    map[string]fsys
	xfers  map[string]*xfer
	sem    chan struct{}
	bySess map[string]string // id вкладки терминала -> id её SFTP
}

func NewFiles(ctx context.Context) *Files {
	return &Files{ctx: ctx, fss: map[string]fsys{"local": localFS{}}, xfers: map[string]*xfer{}, sem: make(chan struct{}, 3), bySess: map[string]string{}}
}

func (f *Files) get(id string) (fsys, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fs, ok := f.fss[id]
	if !ok {
		return nil, errors.New("соединение закрыто, откройте сервер заново")
	}
	return fs, nil
}

// forSession: SFTP поверх уже открытого SSH-соединения вкладки терминала
// (как боковая панель в MobaXterm), без повторного входа.
func (f *Files) forSession(sid string, client *ssh.Client, title string) (FSInfo, error) {
	f.mu.Lock()
	if id, ok := f.bySess[sid]; ok {
		if fs, ok := f.fss[id].(*remoteFS); ok {
			f.mu.Unlock()
			return FSInfo{ID: id, Home: fs.wd, Title: title}, nil
		}
	}
	f.mu.Unlock()
	info, err := f.openRemoteOpt(client, title, true)
	if err != nil {
		return info, err
	}
	f.mu.Lock()
	f.bySess[sid] = info.ID
	f.mu.Unlock()
	return info, nil
}

// closeSession закрывает SFTP вкладки, когда терминал закрылся.
func (f *Files) closeSession(sid string) {
	f.mu.Lock()
	id, ok := f.bySess[sid]
	delete(f.bySess, sid)
	f.mu.Unlock()
	if ok {
		f.Close(id)
	}
}

func (f *Files) openRemote(client *ssh.Client, title string) (FSInfo, error) {
	return f.openRemoteOpt(client, title, false)
}

func (f *Files) openRemoteOpt(client *ssh.Client, title string, shared bool) (FSInfo, error) {
	c, err := sftp.NewClient(client)
	if err != nil {
		if !shared {
			client.Close()
		}
		return FSInfo{}, fmt.Errorf("SFTP недоступен на сервере: %w", err)
	}
	wd, err := c.Getwd()
	if err != nil || wd == "" {
		wd = "/"
	}
	r := &remoteFS{ssh: client, c: c, wd: wd, shared: shared}
	id := newID()
	f.mu.Lock()
	f.fss[id] = r
	f.mu.Unlock()
	go func() {
		_ = client.Wait()
		f.mu.Lock()
		_, alive := f.fss[id]
		delete(f.fss, id)
		f.mu.Unlock()
		if alive {
			emit(f.ctx, "fs:closed", id)
		}
	}()
	return FSInfo{ID: id, Home: wd, Title: title}, nil
}

func (f *Files) List(id, p string) (DirListing, error) {
	fs, err := f.get(id)
	if err != nil {
		return DirListing{}, err
	}
	if p == "~" {
		p = fs.home()
	}
	entries, err := fs.list(p)
	if err != nil {
		return DirListing{}, humanizeFSError(err)
	}
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].Dir != entries[j].Dir {
			return entries[i].Dir
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
	par, hasUp := fs.parent(p)
	return DirListing{Path: p, Parent: par, HasUp: hasUp, Crumbs: fs.crumbs(p), Entries: entries}, nil
}

func (f *Files) Mkdir(id, dir, name string) (string, error) {
	fs, err := f.get(id)
	if err != nil {
		return "", err
	}
	p := fs.join(dir, name)
	return p, humanizeFSError(fs.mkdirAll(p))
}

func (f *Files) Rename(id, from, newName string) error {
	fs, err := f.get(id)
	if err != nil {
		return err
	}
	par, _ := fs.parent(from)
	return humanizeFSError(fs.rename(from, fs.join(par, newName)))
}

func (f *Files) Delete(id string, paths []string) error {
	fs, err := f.get(id)
	if err != nil {
		return err
	}
	for _, p := range paths {
		if err := fs.removeAll(p); err != nil {
			return humanizeFSError(err)
		}
	}
	return nil
}

func (f *Files) Close(id string) {
	if id == "local" {
		return
	}
	f.mu.Lock()
	fs, ok := f.fss[id]
	delete(f.fss, id)
	f.mu.Unlock()
	if ok {
		fs.close()
	}
}

func (f *Files) CloseAll() {
	f.mu.Lock()
	ids := make([]string, 0, len(f.fss))
	for id := range f.fss {
		ids = append(ids, id)
	}
	for _, x := range f.xfers {
		x.cancel()
	}
	f.mu.Unlock()
	for _, id := range ids {
		f.Close(id)
	}
}

func humanizeFSError(err error) error {
	if err == nil {
		return nil
	}
	switch {
	case os.IsPermission(err) || strings.Contains(err.Error(), "permission denied"):
		return errors.New("нет прав доступа")
	case os.IsNotExist(err) || strings.Contains(err.Error(), "file does not exist"):
		return errors.New("файл или папка не найдены")
	case os.IsExist(err):
		return errors.New("уже существует")
	}
	return err
}

// ---------- передачи ----------

type XferInfo struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Status string `json:"status"` // wait | run | done | error | cancel
	Msg    string `json:"msg"`
	Done   int64  `json:"done"`
	Total  int64  `json:"total"`
	Speed  int64  `json:"speed"` // байт в секунду
	Src    string `json:"src"`
	Dst    string `json:"dst"`
	Up     bool   `json:"up"` // загрузка на сервер
}

type xfer struct {
	mu     sync.Mutex
	info   XferInfo
	ctx    context.Context
	cancel context.CancelFunc
	last   time.Time
}

func (x *xfer) snapshot() XferInfo {
	x.mu.Lock()
	defer x.mu.Unlock()
	return x.info
}

// Transfer копирует файлы и папки paths из srcID в папку dstDir на dstID.
// Каждый верхний элемент становится отдельной строкой очереди.
func (f *Files) Transfer(srcID string, paths []string, dstID, dstDir string) error {
	src, err := f.get(srcID)
	if err != nil {
		return err
	}
	dst, err := f.get(dstID)
	if err != nil {
		return err
	}
	for _, p := range paths {
		ctx, cancel := context.WithCancel(context.Background())
		name := src.base(p)
		x := &xfer{ctx: ctx, cancel: cancel, info: XferInfo{
			ID: newID(), Name: name, Status: "wait", Src: p, Dst: dst.join(dstDir, name), Up: src.local() && !dst.local(),
		}}
		f.mu.Lock()
		f.xfers[x.info.ID] = x
		f.mu.Unlock()
		f.emit(x, true)
		go f.run(x, src, dst, p, x.info.Dst)
	}
	return nil
}

func (f *Files) Cancel(id string) {
	f.mu.Lock()
	x, ok := f.xfers[id]
	f.mu.Unlock()
	if ok {
		x.cancel()
	}
}

// Forget убирает завершённые передачи из памяти.
func (f *Files) Forget(ids []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, id := range ids {
		if x, ok := f.xfers[id]; ok {
			st := x.snapshot().Status
			if st != "wait" && st != "run" {
				delete(f.xfers, id)
			}
		}
	}
}

func (f *Files) emit(x *xfer, force bool) {
	x.mu.Lock()
	now := time.Now()
	if !force && now.Sub(x.last) < 200*time.Millisecond {
		x.mu.Unlock()
		return
	}
	x.last = now
	info := x.info
	x.mu.Unlock()
	emit(f.ctx, "xfer:update", info)
}

func (f *Files) run(x *xfer, src, dst fsys, from, to string) {
	select {
	case f.sem <- struct{}{}:
	case <-x.ctx.Done():
		f.finish(x, x.ctx.Err())
		return
	}
	defer func() { <-f.sem }()

	x.mu.Lock()
	x.info.Status = "run"
	x.mu.Unlock()

	total, err := treeSize(x.ctx, src, from)
	if err == nil {
		x.mu.Lock()
		x.info.Total = total
		x.mu.Unlock()
		f.emit(x, true)
		start := time.Now()
		err = f.copyTree(x, src, dst, from, to, start)
	}
	f.finish(x, err)
}

func (f *Files) finish(x *xfer, err error) {
	x.mu.Lock()
	switch {
	case err == nil:
		x.info.Status = "done"
		x.info.Done = x.info.Total
	case errors.Is(err, context.Canceled):
		x.info.Status, x.info.Msg = "cancel", "отменено"
	default:
		x.info.Status, x.info.Msg = "error", humanizeFSError(err).Error()
	}
	x.info.Speed = 0
	x.mu.Unlock()
	f.emit(x, true)
}

func treeSize(ctx context.Context, fs fsys, p string) (int64, error) {
	e, err := fs.stat(p)
	if err != nil {
		return 0, err
	}
	if !e.Dir {
		return e.Size, nil
	}
	var sum int64
	entries, err := fs.list(p)
	if err != nil {
		return 0, err
	}
	for _, c := range entries {
		if ctx.Err() != nil {
			return 0, ctx.Err()
		}
		if c.Link && !c.Dir {
			continue
		}
		n, err := treeSize(ctx, fs, c.Path)
		if err != nil {
			return 0, err
		}
		sum += n
	}
	return sum, nil
}

func (f *Files) copyTree(x *xfer, src, dst fsys, from, to string, start time.Time) error {
	e, err := src.stat(from)
	if err != nil {
		return err
	}
	if !e.Dir {
		return f.copyFile(x, src, dst, from, to, e, start)
	}
	if err := dst.mkdirAll(to); err != nil {
		return err
	}
	entries, err := src.list(from)
	if err != nil {
		return err
	}
	for _, c := range entries {
		if x.ctx.Err() != nil {
			return x.ctx.Err()
		}
		if c.Link && !c.Dir {
			continue // ссылки на файлы не копируем
		}
		if err := f.copyTree(x, src, dst, c.Path, dst.join(to, c.Name), start); err != nil {
			return err
		}
	}
	return nil
}

type progress struct {
	x     *xfer
	f     *Files
	start time.Time
}

func (p *progress) add(n int) error {
	if err := p.x.ctx.Err(); err != nil {
		return err
	}
	p.x.mu.Lock()
	p.x.info.Done += int64(n)
	if el := time.Since(p.start).Seconds(); el > 0.3 {
		p.x.info.Speed = int64(float64(p.x.info.Done) / el)
	}
	p.x.mu.Unlock()
	p.f.emit(p.x, false)
	return nil
}

type countReader struct {
	r io.Reader
	p *progress
}

func (c *countReader) Read(b []byte) (int, error) {
	n, err := c.r.Read(b)
	if n > 0 {
		if perr := c.p.add(n); perr != nil {
			return n, perr
		}
	}
	return n, err
}

type countWriter struct {
	w io.Writer
	p *progress
}

func (c *countWriter) Write(b []byte) (int, error) {
	n, err := c.w.Write(b)
	if n > 0 {
		if perr := c.p.add(n); perr != nil {
			return n, perr
		}
	}
	return n, err
}

func (f *Files) copyFile(x *xfer, src, dst fsys, from, to string, e FileEntry, start time.Time) error {
	in, err := src.open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := dst.create(to)
	if err != nil {
		return err
	}
	pr := &progress{x: x, f: f, start: start}
	// Счётчик ставим на локальную сторону: тогда sftp сам качает файл
	// в несколько параллельных запросов (WriteTo / ReadFrom).
	if dst.local() {
		_, err = io.Copy(&countWriter{w: out, p: pr}, in)
	} else {
		_, err = io.Copy(out, &countReader{r: in, p: pr})
	}
	cerr := out.Close()
	if err == nil {
		err = cerr
	}
	if err != nil {
		if errors.Is(err, context.Canceled) {
			_ = dst.removeAll(to) // недокачанный файл не оставляем
		}
		return err
	}
	_ = dst.chtimes(to, time.Unix(e.Mtime, 0))
	return nil
}
