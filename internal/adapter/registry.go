package adapter

import (
	"fmt"
	"sync"
)

// Role names a function an adapter can be assigned to via configuration.
type Role string

const (
	RoleIndexer Role = "indexer"
	RoleDetail  Role = "detail"
	RoleStream  Role = "stream"
)

// required capability per role
func roleQualifies(role Role, c Capabilities) bool {
	switch role {
	case RoleIndexer:
		return c.FullScan
	case RoleDetail:
		return c.FullScan || c.SeekDecode // full-scan adapters can skip-to-pos
	case RoleStream:
		return c.RemoteStream
	}
	return false
}

// Registry holds all known adapters and their role assignments; safe for
// concurrent use.
type Registry struct {
	mu       sync.RWMutex
	adapters map[string]Decoder
	roles    map[Role]string
	diffSet  []string
}

func NewRegistry() *Registry {
	return &Registry{adapters: map[string]Decoder{}, roles: map[Role]string{}}
}

func (r *Registry) Register(d Decoder) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.adapters[d.Name()] = d
}

func (r *Registry) Get(name string) Decoder {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.adapters[name]
}

func (r *Registry) All() []Decoder {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]Decoder, 0, len(r.adapters))
	for _, d := range r.adapters {
		out = append(out, d)
	}
	return out
}

func (r *Registry) SetRole(role Role, name string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.validateRole(role, name); err != nil {
		return err
	}
	r.roles[role] = name
	return nil
}

func (r *Registry) validateRole(role Role, name string) error {
	d, ok := r.adapters[name]
	if !ok {
		return fmt.Errorf("unknown adapter %q", name)
	}
	if !roleQualifies(role, d.Capabilities()) {
		return fmt.Errorf("adapter %q lacks capabilities for role %q", name, role)
	}
	return nil
}

func (r *Registry) ForRole(role Role) Decoder {
	r.mu.RLock()
	defer r.mu.RUnlock()
	name, ok := r.roles[role]
	if !ok {
		return nil
	}
	return r.adapters[name]
}

func (r *Registry) SetDiffSet(names []string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.validateDiffSet(names); err != nil {
		return err
	}
	r.diffSet = append([]string(nil), names...)
	return nil
}

func (r *Registry) validateDiffSet(names []string) error {
	for _, n := range names {
		if _, ok := r.adapters[n]; !ok {
			return fmt.Errorf("unknown adapter %q in diff set", n)
		}
	}
	return nil
}

// UpdateRoles validates a partial role update and publishes it together after
// persist succeeds. The callback must not call into the registry.
func (r *Registry) UpdateRoles(indexer, detail string, diff []string, persist func() error) error {
	if indexer == "" && detail == "" && len(diff) == 0 {
		return persist()
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if indexer != "" {
		if err := r.validateRole(RoleIndexer, indexer); err != nil {
			return err
		}
	}
	if detail != "" {
		if err := r.validateRole(RoleDetail, detail); err != nil {
			return err
		}
	}
	if err := r.validateDiffSet(diff); err != nil {
		return err
	}
	if err := persist(); err != nil {
		return err
	}
	if indexer != "" {
		r.roles[RoleIndexer] = indexer
	}
	if detail != "" {
		r.roles[RoleDetail] = detail
	}
	if len(diff) > 0 {
		r.diffSet = append([]string(nil), diff...)
	}
	return nil
}

func (r *Registry) DiffSet() []Decoder {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]Decoder, 0, len(r.diffSet))
	for _, n := range r.diffSet {
		out = append(out, r.adapters[n])
	}
	return out
}
