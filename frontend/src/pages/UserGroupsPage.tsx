import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, RefreshCw, UsersRound, X } from 'lucide-react';
import { useUserData } from '@/hooks/useUserData';
import type { User } from '@/types';
import { apiPut, type ApiResponse } from '@/utils/fetchInterceptor';
import { deselectShareUsers, selectShareUsers } from '@/utils/shareUserSelection';

interface UserGroup {
  name: string;
  members: string[];
}

function collectGroups(users: User[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const user of users) {
    for (const name of new Set(user.userGroups)) {
      const members = groups.get(name) ?? [];
      members.push(user.username);
      groups.set(name, members);
    }
  }
  return groups;
}

export default function UserGroupsPage() {
  const { t } = useTranslation();
  const { users, loading, error, triggerRefresh } = useUserData();
  const groups = useMemo(() => collectGroups(users), [users]);
  const [editing, setEditing] = useState<UserGroup | null>(null);

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="hub-h1">{t('users.userGroups')}</h1>
          <p className="hub-sub">{t('userGroups.description')}</p>
        </div>
        <div className="flex gap-2">
          <button className="hub-btn" disabled={loading} onClick={triggerRefresh}>
            <RefreshCw size={13} /> {t('common.refresh')}
          </button>
          <button
            className="hub-btn primary"
            disabled={loading || !!error || !users.length}
            onClick={() => setEditing({ name: '', members: [] })}
          >
            <Plus size={13} /> {t('userGroups.create')}
          </button>
        </div>
      </div>
      {loading ? (
        <div className="hub-card p-10 text-center">{t('app.loading')}</div>
      ) : error ? (
        <div role="alert" className="hub-card p-4 text-[var(--hub-err)]">
          {error}
        </div>
      ) : groups.size === 0 ? (
        <div className="hub-card flex flex-col items-center gap-3 p-10 text-[var(--hub-ink-3)]">
          <UsersRound size={22} aria-hidden="true" />
          <p>{t('userGroups.empty')}</p>
        </div>
      ) : (
        <div className="hub-card overflow-hidden">
          <div className="hub-row head max-sm:hidden! sm:grid-cols-[1fr_2fr_10rem]">
            <div>{t('userGroups.name')}</div>
            <div>{t('userGroups.members')}</div>
            <div className="text-right">{t('common.actions')}</div>
          </div>
          {Array.from(groups)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, members]) => (
              <div key={name} className="hub-row hover sm:grid-cols-[1fr_2fr_10rem]">
                <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
                  <UsersRound size={15} className="shrink-0 text-[var(--hub-ink-3)]" />
                  <span className="break-all">{name}</span>
                </div>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="hub-tag shrink-0">{members.length}</span>
                  <span className="truncate text-[13px] text-[var(--hub-ink-2)]">
                    {members.join(', ')}
                  </span>
                </div>
                <button
                  className="hub-btn sm justify-self-start sm:justify-self-end"
                  onClick={() => setEditing({ name, members })}
                >
                  {t('userGroups.manage')}
                </button>
              </div>
            ))}
        </div>
      )}
      {editing && (
        <MembershipDialog
          group={editing}
          users={users}
          groups={groups}
          onCancel={() => setEditing(null)}
          onRefresh={() => {
            setEditing(null);
            triggerRefresh();
          }}
        />
      )}
    </div>
  );
}

interface MembershipDialogProps {
  group: UserGroup;
  users: User[];
  groups: Map<string, string[]>;
  onCancel: () => void;
  onRefresh: () => void;
}

function MembershipDialog({ group, users, groups, onCancel, onRefresh }: MembershipDialogProps) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(group.name);
  const [members, setMembers] = useState(group.members);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const creating = !group.name;
  const groupName = name.trim();
  const duplicate = creating && groups.has(groupName);
  const query = search.trim().toLowerCase();
  const filtered = users.filter(
    (user) =>
      user.username.toLowerCase().includes(query) || user.email?.toLowerCase().includes(query),
  );
  const selected = new Set(members);
  const changed =
    selected.size !== group.members.length || group.members.some((member) => !selected.has(member));
  const conflict = error === 'userGroups.conflict';
  const canSave = groupName && !duplicate && changed && !saving && !conflict;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError(undefined);
    const result = await apiPut<ApiResponse>('/users/groups/members', {
      name: groupName,
      previousMembers: group.members,
      members,
    });
    if (result.success) {
      onRefresh();
      return;
    }
    setSaving(false);
    setError(
      result.error === 'membership-conflict' ? 'userGroups.conflict' : 'userGroups.saveError',
    );
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="members-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onCancel();
      }}
      className="hub-card fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-lg overflow-hidden p-0 shadow-lg backdrop:bg-black/50"
    >
      <form onSubmit={save} className="flex max-h-[90dvh] flex-col gap-4 p-5 text-[var(--hub-ink)]">
        <div className="flex items-center justify-between gap-3">
          <h2 id="members-title" className="break-all text-lg font-semibold">
            {creating ? t('userGroups.create') : group.name}
          </h2>
          <button
            type="button"
            className="hub-icon-btn shrink-0"
            disabled={saving}
            aria-label={t('common.close')}
            onClick={onCancel}
          >
            <X size={16} />
          </button>
        </div>
        {creating && (
          <div className="flex flex-col gap-1.5 text-sm">
            <label htmlFor="group-name">{t('userGroups.name')}</label>
            <input
              id="group-name"
              aria-describedby="group-name-hint"
              className="hub-input"
              required
              pattern="[^,]+"
              disabled={saving}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <span id="group-name-hint" className="hub-sub">
              {t('userGroups.nameHint')}
            </span>
            {duplicate && (
              <span role="alert" className="text-[var(--hub-err)]">
                {t('userGroups.duplicate')}
              </span>
            )}
          </div>
        )}
        <div className="flex min-h-0 flex-col gap-2">
          <div className="text-sm font-medium">
            {t('userGroups.members')} ({members.length})
          </div>
          <input
            type="search"
            className="hub-input shrink-0"
            aria-label={t('server.shareUserSearchLabel')}
            placeholder={t('userGroups.search')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className="max-h-[42dvh] overflow-y-auto rounded-lg border border-[var(--hub-line)]">
            {filtered.length === 0 && (
              <p className="hub-sub p-4">{t('server.noMatchingShareUsers')}</p>
            )}
            {filtered.map(({ username, email, disabled }) => (
              <label
                key={username}
                className="flex cursor-pointer items-center gap-3 border-b border-[var(--hub-line-2)] px-3 py-2 last:border-0 hover:bg-[var(--hub-surface-hover)]"
              >
                <input
                  type="checkbox"
                  aria-label={username}
                  disabled={saving}
                  checked={selected.has(username)}
                  onChange={(event) => {
                    const toggle = event.target.checked ? selectShareUsers : deselectShareUsers;
                    setMembers(toggle(members, [username]));
                  }}
                />
                <div className="min-w-0">
                  <div className="truncate text-sm">{username}</div>
                  {email && <div className="truncate text-xs text-[var(--hub-ink-3)]">{email}</div>}
                </div>
                {disabled && <span className="hub-tag ml-auto">{t('users.suspended')}</span>}
              </label>
            ))}
          </div>
        </div>
        {!creating && members.length === 0 && (
          <p className="hub-sub">{t('userGroups.clearHint')}</p>
        )}
        {error && (
          <p role="alert" className="text-sm text-[var(--hub-err)]">
            {t(error)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="hub-btn" disabled={saving} onClick={onCancel}>
            {t('common.cancel')}
          </button>
          {conflict ? (
            <button type="button" className="hub-btn primary" onClick={onRefresh}>
              {t('common.refresh')}
            </button>
          ) : (
            <button type="submit" className="hub-btn primary" disabled={!canSave}>
              {t(saving ? 'common.saving' : 'common.save')}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}
