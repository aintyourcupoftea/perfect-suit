import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog, ErrorNotice, LoadingBlock, Notice, PageHead } from '../components/ui.tsx';
import { api, type WorkspaceView } from '../lib/api.ts';
import { fmtDate } from '../lib/format.ts';
import { qk, useStatus, useSwitchProfile, useWorkspaces } from '../lib/hooks.ts';

const MAX_NAME = 40;

function RenameForm({ profile, onDone }: { profile: WorkspaceView; onDone: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(profile.name);
  const rename = useMutation({
    mutationFn: () => api<WorkspaceView>('PATCH', `/api/workspaces/${profile.id}`, { name }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.workspaces });
      void qc.invalidateQueries({ queryKey: qk.status });
      onDone();
    },
  });
  return (
    <form
      className="stack-sm"
      onSubmit={(e) => {
        e.preventDefault();
        rename.mutate();
      }}
    >
      <div className="row">
        <label htmlFor={`rename-${profile.id}`} className="sr-only">
          New name for {profile.name}
        </label>
        <input id={`rename-${profile.id}`} className="input" style={{ height: 32, maxWidth: 240 }} value={name} maxLength={MAX_NAME} autoFocus autoComplete="off" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && onDone()} />
        <button className="btn btn-sm" type="submit" disabled={!name.trim() || rename.isPending}>
          Save
        </button>
        <button className="btn btn-quiet btn-sm" type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
      {rename.error && <ErrorNotice error={rename.error} />}
    </form>
  );
}

export function Profiles() {
  const qc = useQueryClient();
  const status = useStatus();
  const list = useWorkspaces();
  const switcher = useSwitchProfile();
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [target, setTarget] = useState<WorkspaceView | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api('DELETE', `/api/workspaces/${id}`, { confirm: 'DELETE PROFILE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.workspaces });
      void qc.invalidateQueries({ queryKey: qk.status });
      setTarget(null);
    },
  });
  const profiles = list.data?.workspaces ?? [];
  const active = profiles.find((p) => p.active);
  const running = status.data?.activeOperations.length ?? 0;

  return (
    <div className="page">
      <PageHead
        title="Profiles"
        lead="Each profile keeps its own resume, job analyses, suits and settings. Perfect Suit works for whichever profile is active."
      />

      {running > 0 && active && (
        <div style={{ marginBottom: 'var(--s-5)' }}>
          <Notice tone="warn" title={`AI work is still running for ${active.name}.`}>
            You can switch profiles as soon as it finishes, or cancel it where it’s running.
          </Notice>
        </div>
      )}
      {switcher.error && (
        <div style={{ marginBottom: 'var(--s-5)' }}>
          <ErrorNotice error={switcher.error} />
        </div>
      )}

      {list.isLoading ? (
        <LoadingBlock lines={3} />
      ) : list.error ? (
        <ErrorNotice error={list.error} />
      ) : (
        <table className="ledger">
          <thead>
            <tr>
              <th>Name</th>
              <th className="hide-sm">Added</th>
              <th className="r">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {profiles.map((p) => (
              <tr key={p.id}>
                <td>
                  {renaming === p.id ? (
                    <RenameForm profile={p} onDone={() => setRenaming(null)} />
                  ) : (
                    <div className="row" style={{ gap: 'var(--s-2)' }}>
                      <span className="req-text" style={{ overflowWrap: 'anywhere' }}>{p.name}</span>
                      {p.active && <span className="tag tag-chalk">Active</span>}
                    </div>
                  )}
                </td>
                <td className="hide-sm faint">{fmtDate(p.createdAt)}</td>
                <td className="r">
                  <div className="row" style={{ justifyContent: 'flex-end', gap: 'var(--s-2)', flexWrap: 'wrap' }}>
                    {!p.active && (
                      <button className="btn btn-sm" aria-label={`Switch to ${p.name}`} disabled={running > 0 || switcher.isPending} onClick={() => switcher.mutate({ id: p.id })}>
                        <ArrowLeftRight className="icon-sm" aria-hidden="true" /> Switch
                      </button>
                    )}
                    {renaming !== p.id && (
                      <button className="btn btn-quiet btn-sm" aria-label={`Rename ${p.name}`} title="Rename" onClick={() => setRenaming(p.id)}>
                        <Pencil className="icon-sm" aria-hidden="true" />
                      </button>
                    )}
                    {!p.active && (
                      <button className="btn btn-quiet btn-sm" aria-label={`Delete ${p.name}`} title="Delete" onClick={() => setTarget(p)}>
                        <Trash2 className="icon-sm" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <section className="section">
        <div className="section-head">
          <h2>Add a profile</h2>
          <p>For someone else, or a second career direction of your own.</p>
        </div>
        <form
          className="row"
          style={{ alignItems: 'flex-end' }}
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) switcher.mutate({ name });
          }}
        >
          <div className="field" style={{ flex: '1 1 240px', maxWidth: 360 }}>
            <label htmlFor="new-profile">Name</label>
            <input id="new-profile" className="input" value={name} maxLength={MAX_NAME} placeholder="Who is this profile for?" autoComplete="off" onChange={(e) => setName(e.target.value)} />
          </div>
          <button className="btn btn-primary" type="submit" disabled={!name.trim() || running > 0 || switcher.isPending}>
            Add and switch to it
          </button>
        </form>
        <p className="xs faint" style={{ marginTop: 'var(--s-3)' }}>
          A new profile starts with the privacy notice and a resume upload. It borrows {active ? `${active.name}’s` : 'this profile’s'} model, document and gap-limit
          settings, which you can change in Settings.
        </p>
      </section>

      <ConfirmDialog
        open={target !== null}
        title={`Delete the “${target?.name ?? ''}” profile?`}
        confirmLabel="Delete profile"
        requireText={target?.name}
        busy={remove.isPending}
        onClose={() => {
          setTarget(null);
          remove.reset();
        }}
        onConfirm={() => target && remove.mutate(target.id)}
      >
        <p>Its resumes, profile versions, job analyses, every suit and its stored files, and its settings are permanently erased from Perfect Suit. Other profiles are not touched, and suits saved to folders stay where they are.</p>
        {remove.error && <ErrorNotice error={remove.error} />}
      </ConfirmDialog>
    </div>
  );
}
