import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Eye } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { copyText } from '@/utils/clipboard';
import { apiPost, type ApiResponse } from '@/utils/fetchInterceptor';
import type { BearerKey } from '@/types';

export default function PersonalKeyActions({ keyData }: { keyData: BearerKey }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const hide = () => {
      if (document.hidden) {
        request.current?.abort();
        setToken('');
        setBusy(false);
      }
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      request.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    const element = dialog.current;
    element?.showModal();
    const timer = window.setTimeout(() => setToken(''), 30000);
    return () => {
      window.clearTimeout(timer);
      element?.close();
    };
  }, [token]);

  const copy = async (value: string) => {
    const ok = await copyText(value);
    showToast(t(ok ? 'common.copySuccess' : 'common.copyFailed'), ok ? 'success' : 'error');
    return ok;
  };

  const fetchSecret = async (copyOnly: boolean) => {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    const result = await apiPost<ApiResponse<{ token: string }>>(
      `/auth/keys/${encodeURIComponent(keyData.id)}/reveal`,
      {},
      { cache: 'no-store', signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    setBusy(false);
    if (!result.success || !result.data?.token) {
      showToast(
        t(
          result.error === 'key-not-saved'
            ? 'settings.personalKeyPending'
            : 'settings.personalKeyError',
        ),
        'error',
      );
      return;
    }
    if (copyOnly) {
      await copy(result.data.token);
    } else {
      setToken(result.data.token);
    }
  };

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        className="hub-icon-btn sm"
        title={t('common.view')}
        aria-label={`${t('common.view')} ${keyData.name}`}
        disabled={busy}
        onClick={() => void fetchSecret(false)}
      >
        <Eye size={14} />
      </button>
      <button
        type="button"
        className="hub-icon-btn sm"
        title={t('common.copy')}
        aria-label={`${t('common.copy')} ${keyData.name}`}
        disabled={busy}
        onClick={() => void fetchSecret(true)}
      >
        <Copy size={14} />
      </button>
      {token && (
        <dialog
          ref={dialog}
          aria-label={keyData.name}
          onCancel={() => setToken('')}
          className="hub-card fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md whitespace-normal p-5 font-sans text-[var(--hub-ink)] shadow-lg backdrop:bg-black/50"
        >
          <h2 className="break-all text-base font-semibold">{keyData.name}</h2>
          <p className="hub-sub">{t('settings.personalKeyTimeout')}</p>
          <code className="my-4 block select-all break-all rounded bg-[var(--hub-bg-2)] p-3 text-sm">
            {token}
          </code>
          <div className="flex justify-end gap-2">
            <button type="button" className="hub-btn" onClick={() => setToken('')}>
              {t('common.close')}
            </button>
            <button type="button" className="hub-btn primary" onClick={() => void copy(token)}>
              <Copy size={14} /> {t('common.copy')}
            </button>
          </div>
        </dialog>
      )}
    </span>
  );
}
