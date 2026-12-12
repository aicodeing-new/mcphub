import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Share2, X } from 'lucide-react';

interface GroupPublishedToolsProps {
  name: string;
  tools: string[];
}

// Group-only access provides the published names, not the upstream status or inventory.
export default function GroupPublishedTools({ name, tools }: GroupPublishedToolsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const title = `${name} · ${t('groups.sharedTools')}`;
  return (
    <>
      <button
        type="button"
        data-route-source="server"
        className="group-route-node"
        title={title}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <span className="group-route-marker text-[var(--hub-ink-2)]">
          <Share2 size={12} aria-hidden="true" />
          <span className="sr-only">{t('groups.sharedTools')}</span>
        </span>
        <span className="hub-mono min-w-0 flex-1 truncate">{name}</span>
        <span className="group-route-value hub-mono flex items-center gap-1">
          {t('groups.toolCount', { count: tools.length })}
          <ChevronRight size={12} aria-hidden="true" />
        </span>
      </button>
      {open && <SharedToolsDialog name={name} tools={tools} onClose={() => setOpen(false)} />}
    </>
  );
}

function SharedToolsDialog({
  name,
  tools,
  onClose,
}: GroupPublishedToolsProps & { onClose: () => void }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const label = t('groups.sharedTools');
  const search = t('groups.bulkSearchLabel', { capability: label });
  const filter = query.trim().toLowerCase();
  const matches = tools.filter((tool) => tool.toLowerCase().includes(filter));

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-label={`${name} · ${label}`}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="hub-card fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-lg p-0 text-[var(--hub-ink)] shadow-lg backdrop:bg-black/50"
    >
      <div className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              {label}
              <span
                className="hub-mono text-xs font-normal text-[var(--hub-ink-2)]"
                aria-live="polite"
              >
                {filter && `${matches.length}/`}
                {tools.length}
              </span>
            </h2>
            <p className="hub-mono mt-1 wrap-anywhere text-xs text-[var(--hub-ink-2)]">{name}</p>
          </div>
          <button
            type="button"
            className="hub-icon-btn"
            aria-label={t('common.close')}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <input
          type="search"
          className="hub-input w-full"
          placeholder={search}
          aria-label={search}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div
          className={`overflow-y-auto overscroll-contain rounded-md border border-[var(--hub-line)] ${tools.length > 10 ? 'h-[min(26rem,50dvh)]' : 'max-h-[50dvh]'}`}
        >
          {matches.length ? (
            <ul className="hub-mono divide-y divide-[var(--hub-line-2)] text-xs">
              {matches.map((tool) => (
                <li key={tool} className="wrap-anywhere px-3 py-2.5">
                  {tool}
                </li>
              ))}
            </ul>
          ) : (
            <p className="hub-sub p-3" role="status">
              {t('groups.noMatchingItems')}
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}
