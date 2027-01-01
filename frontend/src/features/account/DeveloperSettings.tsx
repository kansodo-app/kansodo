import { inputText } from '../../shared/text';
import { ReauthenticationRequired } from '../../shared/errors';
import { remainingVerificationMs, verifyTokenAction, type TokenDraft } from './tokenVerification';
import FieldSelect from '../../shared/ui/FieldSelect';
import { sameSelection } from '../../shared/sameSelection';
import { SubmitButton, ValidatedForm } from '../../shared/ui/ValidatedForm';
import { useEffect, useReducer, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  CircleCheck,
  Clock3,
  Copy,
  Ellipsis,
  KeyRound,
  Pencil,
  RefreshCw,
  ShieldCheck,
  Timer,
  Trash2,
} from 'lucide-react';
import {
  api,
  developerUrl,
  type PersonalToken,
  type TokenEvent,
  type TokenUsage,
  type UsageHistory,
} from '../../shared/api';
import type { Preferences, Workspace } from '../../shared/contracts';
import {
  activityClock,
  formatTimestamp,
  formatTimestampParts,
  millisecondsPerDay,
  todayInTimezone,
} from '../../shared/dates';
import { useActionFeedback } from '../../shared/useActionFeedback';
import { useDropdown } from '../../shared/useDropdown';
import DatePicker from '../../shared/ui/DatePicker';
import { DEFAULT_PAGE_SIZE } from '../../shared/contracts';
import Pagination, { pageCount } from '../../shared/ui/Pagination';
import Modal from '../../shared/ui/Modal';
import { SelectOptions } from '../../shared/ui/fieldValidation';
import TokenFilter, { RevokedBadge } from './TokenFilter';
import UsageMeter from './UsageMeter';
import UsageChart from './UsageChart';

const tokenLimit = 10;
const permissions = { read: 'Read-only', write: 'Read and write', full: 'Full task access' };
const details = {
  read: 'View tasks, workspaces, tags and analytics.',
  write: 'View, create, edit, complete, pause and resume tasks.',
  full: 'Create, edit, complete and delete tasks. Pause or resume recurring tasks and skip individual occurrences.',
};
type TokenAction = 'edit' | 'regenerate' | 'revoke';
type RestoredDraft = TokenDraft & { returned: boolean };
type Action = ({ type: 'create' } | { type: TokenAction; token: PersonalToken }) & {
  restored?: RestoredDraft;
};
type Props = {
  workspaces: Workspace[];
  preferences: Preferences;
  onNotice: (message: string) => void;
};

function tokenFilterOptions(
  tokens: PersonalToken[],
  history: Pick<TokenEvent, 'token_id' | 'name' | 'revoked'>[] = [],
) {
  const options = new Map(tokens.map(({ id, name }) => [id, { name, revoked: false }]));
  // History is newest first. Prefer the live name when a token has been renamed.
  for (const { token_id, name, revoked } of history) {
    const option = options.get(token_id);
    if (!option) options.set(token_id, { name, revoked });
    else if (revoked) option.revoked = true;
  }

  const counts = new Map<string, number>();
  for (const { name } of options.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  for (const [id, option] of options) {
    const { name } = option;
    if (counts.get(name) === 1) continue;
    const token = tokens.find((item) => item.id === id);
    const identifier = token ? '••••' + token.suffix : 'ID ' + id.slice(0, 8);
    option.name = `${identifier} · ${name}`;
  }
  return options;
}

export default function DeveloperSettings({
  preferences,
  workspaces,
  onNotice,
  initialDraft,
  onDraftLoaded,
}: Props & { initialDraft?: RestoredDraft; onDraftLoaded: () => void }) {
  const [tab, setTab] = useState('Tokens');
  const [action, setAction] = useState<Action>();
  const [version, reload] = useReducer((value: number) => value + 1, 0);
  const [tokens, setTokens] = useState<PersonalToken[]>();
  const [usage, setUsage] = useState<TokenUsage>();
  const [events, setEvents] = useState<TokenEvent[]>();
  const [history, setHistory] = useState<UsageHistory>();
  const [filters, setFilters] = useState({ method: '', status: '', tokenId: '' });
  const { method, status, tokenId } = filters;
  const [activityPage, setActivityPage] = useState(1);
  const activityHeading = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setFailed(false);
    async function load<T>(request: Promise<T>, update: (value: T) => void) {
      try {
        const data = await request;
        if (!signal.aborted) update(data);
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    }
    void load(api.tokenUsage(signal), setUsage);
    void load(api.tokens(signal), setTokens);
    if (tab === 'Activity') void load(api.tokenActivity(signal), setEvents);
    if (tab === 'Usage') void load(api.usageHistory(signal), setHistory);
    return () => controller.abort();
  }, [version, tab]);

  useEffect(() => {
    if (action) return;
    const refresh = () => {
      if (!document.hidden) reload();
    };
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [action, tab]);

  useEffect(() => {
    if (!initialDraft || !tokens) return;
    onDraftLoaded();
    const { type, tokenId } = initialDraft;
    if (type === 'create') {
      setAction({ type, restored: initialDraft });
      return;
    }
    const token = tokens.find((item) => item.id === tokenId);
    if (token) setAction({ type, token, restored: initialDraft });
    else onNotice('This token is no longer available.');
  }, [initialDraft, tokens, onDraftLoaded, onNotice]);

  const tokenOptions = tokenFilterOptions(tokens ?? [], tab === 'Usage' ? history?.series : events);
  const selectedToken = tokenOptions.has(tokenId) ? tokenId : '';
  const visibleEvents = events?.filter(
    (event) =>
      (!selectedToken || event.token_id === selectedToken) &&
      (!method || event.method === method) &&
      (!status || Math.floor(event.status / 100) === Number(status)),
  );

  function tokenChanged(token: PersonalToken) {
    if (action?.type === 'revoke') {
      // Reload the historical status before showing either report again.
      setEvents(undefined);
      setHistory(undefined);
    }
    // Keep confirmed changes visible even if the following refresh fails.
    setTokens((current = []) => {
      if (action?.type === 'edit') {
        return current.map((item) => (item.id === token.id ? token : item));
      }
      const rest = current.filter((item) => item.id !== token.id);
      return action?.type === 'revoke' ? rest : [token, ...rest];
    });
    reload();
  }

  function filterActivity(changes: Partial<typeof filters>) {
    setFilters((current) => ({ ...current, ...changes }));
    setActivityPage(1);
  }

  function viewActivity(token: PersonalToken) {
    filterActivity({ tokenId: token.id, method: '', status: '' });
    setTab('Activity');
    requestAnimationFrame(() => {
      activityHeading.current?.focus({ preventScroll: true });
      activityHeading.current?.scrollIntoView({ block: 'nearest' });
    });
  }

  const pages = pageCount(visibleEvents?.length ?? 0, DEFAULT_PAGE_SIZE);
  const page = Math.min(activityPage, pages);
  const offset = (page - 1) * DEFAULT_PAGE_SIZE;
  const pageEvents = visibleEvents?.slice(offset, offset + DEFAULT_PAGE_SIZE);

  function loadStatus(loaded: boolean, label: string) {
    if (loaded && !failed) return null;
    return (
      <p className="account-description" role={failed ? 'alert' : 'status'}>
        {failed ? "We couldn't load developer settings." : `Loading ${label}…`}
      </p>
    );
  }

  return (
    <>
      <p className="account-description">
        Use the Kansodo API to build integrations with your tasks and workspaces.
      </p>
      <div className="account-session-actions">
        <a
          className="button secondary"
          href={developerUrl + '/redoc'}
          target="_blank"
          rel="noopener noreferrer"
        >
          API documentation <ArrowUpRight size={16} />
        </a>
        <a
          className="button secondary"
          href={developerUrl + '/openapi.json'}
          target="_blank"
          rel="noopener noreferrer"
        >
          OpenAPI specification <ArrowUpRight size={16} />
        </a>
      </div>

      {usage && (
        <div className={usage.remaining === 0 ? 'token-usage at-limit' : 'token-usage'}>
          <UsageMeter
            label="API usage"
            used={usage.limit - usage.remaining}
            limit={usage.limit}
            unit="requests"
          />
          <div className="token-usage-details">
            <span>{usage.remaining.toLocaleString()} remaining across all tokens</span>
            <span>
              <Clock3 size={14} aria-hidden="true" />
              {usage.reset_at
                ? 'Resets at ' +
                  activityClock(preferences.timezone, preferences.time_format).format(
                    usage.reset_at * 1000,
                  )
                : '15-minute window'}
            </span>
          </div>
        </div>
      )}
      <nav className="token-tabs" aria-label="Developer settings">
        {['Tokens', 'Activity', 'Usage'].map((item) => (
          <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}>
            {item}
          </button>
        ))}
      </nav>
      {tab === 'Usage' && (
        <div className="account-email-form token-history">
          {loadStatus(!!history, 'usage')}
          {history && (
            <UsageChart history={history} options={tokenOptions} preferences={preferences} />
          )}
        </div>
      )}
      {tab === 'Activity' && (
        <div className="account-email-form token-activity">
          <div className="token-activity-heading" ref={activityHeading} tabIndex={-1}>
            <h3>Token activity</h3>
            <div className="token-filters">
              <label className="select-control">
                <ArrowLeftRight size={16} aria-hidden="true" />
                <select
                  aria-label="Filter by method"
                  value={method}
                  onChange={(e) => filterActivity({ method: e.target.value })}
                >
                  <option value="">All methods</option>
                  {['GET', 'POST', 'PATCH', 'DELETE'].map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </label>
              <label className="select-control">
                <CircleCheck size={16} aria-hidden="true" />
                <select
                  aria-label="Filter by status"
                  value={status}
                  onChange={(e) => filterActivity({ status: e.target.value })}
                >
                  <option value="">All statuses</option>
                  <option value="2">Success (2xx)</option>
                  <option value="4">Client errors (4xx)</option>
                  <option value="5">Server errors (5xx)</option>
                </select>
              </label>
              <TokenFilter
                label="Filter by token"
                value={selectedToken}
                options={tokenOptions}
                onChange={(tokenId) => filterActivity({ tokenId })}
              />
            </div>
          </div>
          {loadStatus(!!events, 'activity')}
          {visibleEvents?.length === 0 && (
            <p className="account-description account-empty" role="status">
              {method || status
                ? 'No requests match these filters.'
                : selectedToken
                  ? 'No recent requests for this token.'
                  : 'No requests yet.'}
            </p>
          )}
          <ul className="account-sessions">
            {pageEvents?.map((event) => (
              <li key={event.id}>
                <div className="account-session-details">
                  <span className="token-name-with-status">
                    <strong>{event.name}</strong>
                    {event.revoked && <RevokedBadge />}
                  </span>
                  <p>
                    <code>
                      {event.method} {event.endpoint}
                    </code>
                  </p>
                  <p>
                    {formatTimestamp(event.occurred_at, preferences)} ·{' '}
                    {event.ip ?? 'IP unavailable'}
                  </p>
                </div>
                <div className="token-response">
                  {event.duration_ms != null && (
                    <span className="token-duration" title="Server response time">
                      <Timer size={15} strokeWidth={1.8} aria-hidden="true" />
                      {event.duration_ms || '<1'} ms
                    </span>
                  )}
                  <span
                    className="token-badge"
                    data-tone={event.status >= 400 ? 'danger' : 'success'}
                  >
                    HTTP {event.status}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <Pagination
            label="Activity pages"
            page={page}
            pageCount={pages}
            onPageChange={(next) => {
              setActivityPage(next);
              activityHeading.current?.scrollIntoView({ block: 'start' });
            }}
          />
        </div>
      )}
      {tab === 'Tokens' && (
        <div className="account-email-form">
          <h3>Personal access tokens</h3>
          <p className="account-description">
            Create a separate token for each integration. Treat it like a password.
          </p>
          {loadStatus(!!tokens, 'tokens')}
          {tokens && (
            <>
              <div className="account-session-actions token-controls">
                <button
                  className="button primary"
                  disabled={tokens.length >= tokenLimit}
                  onClick={() => setAction({ type: 'create' })}
                >
                  Generate new token
                </button>
                <span>
                  {tokens.length} of {tokenLimit} tokens
                  {tokens.length >= tokenLimit && ' · Revoke one to free a slot.'}
                </span>
              </div>
              <ul className="token-list">
                {tokens.map((token) => (
                  <TokenCard
                    key={token.id}
                    token={token}
                    preferences={preferences}
                    workspaces={workspaces}
                    onAction={setAction}
                    onViewActivity={viewActivity}
                  />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {action && (
        <TokenDialog
          action={action}
          workspaces={workspaces}
          preferences={preferences}
          onNotice={onNotice}
          onClose={() => setAction(undefined)}
          onChange={tokenChanged}
        />
      )}
    </>
  );
}

function TokenCard({
  token,
  preferences,
  workspaces,
  onAction,
  onViewActivity,
}: Pick<Props, 'preferences' | 'workspaces'> & {
  token: PersonalToken;
  onViewActivity: (token: PersonalToken) => void;
  onAction: (action: Action) => void;
}) {
  const menu = useDropdown();
  const remaining = token.expires_at ? Date.parse(token.expires_at) - Date.now() : Infinity;
  const expired = remaining <= 0;
  const expiryTone = expired
    ? 'danger'
    : remaining <= 7 * millisecondsPerDay
      ? 'warning'
      : undefined;
  const scope = token.workspace_ids
    ?.map((id) => workspaces.find((w) => w.id === id)?.name ?? 'Deleted workspace')
    .join(', ');
  const lastIP = token.last_used_ip && (
    <span className="token-last-ip">
      Last used from <code>{token.last_used_ip}</code>
    </span>
  );

  function select(type: TokenAction) {
    menu.close();
    onAction({ type, token });
  }

  return (
    <li className="token-card">
      <div className="token-heading">
        <KeyRound className="token-key" strokeWidth={1.8} />
        <div className="token-identity">
          <strong className="token-name">{token.name}</strong>
          <div className="token-meta">
            <span>
              {permissions[token.permission]} · {scope ?? 'All workspaces'}
            </span>
            <code>••••{token.suffix}</code>
          </div>
        </div>
        <details className="token-menu" {...menu.props}>
          <summary aria-label={`Actions for ${token.name}`}>
            <Ellipsis size={20} />
          </summary>
          <div className="profile-dropdown">
            <button
              onClick={() => {
                menu.close();
                onViewActivity(token);
              }}
            >
              <Activity size={16} /> View activity
            </button>
            <button onClick={() => select('edit')}>
              <Pencil size={16} /> Edit
            </button>
            <button onClick={() => select('regenerate')}>
              <RefreshCw size={16} /> Regenerate
            </button>
            <button onClick={() => select('revoke')}>
              <Trash2 size={16} /> Revoke
            </button>
          </div>
        </details>
      </div>
      <dl className="token-dates" data-tone={expiryTone}>
        <TokenDate label="Created" value={token.created_at} preferences={preferences} />
        <TokenDate label="Last used" value={token.last_used_at} preferences={preferences} />
        <TokenDate
          label={expired ? 'Expired' : 'Expires'}
          value={token.expires_at}
          preferences={preferences}
        />
      </dl>
      {token.ip_allowlist ? (
        <details className="token-allowlist">
          <summary>
            <span className="token-allowlist-label">
              <ShieldCheck size={17} />
              <span>IP allowlist</span> <b>{token.ip_allowlist.length}</b>
              <ChevronDown size={16} />
            </span>
            {lastIP}
          </summary>
          <div>
            {token.ip_allowlist.map((address) => (
              <code key={address}>{address}</code>
            ))}
          </div>
        </details>
      ) : (
        lastIP
      )}
    </li>
  );
}

function TokenDate({
  label,
  value,
  preferences,
}: {
  label: string;
  value: string | null;
  preferences: Preferences;
}) {
  const parts = value && formatTimestampParts(value, preferences);
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {parts ? (
          <time dateTime={value}>
            {parts.date} <span>{parts.time}</span>
          </time>
        ) : (
          'Never'
        )}
      </dd>
    </div>
  );
}

function TokenDialog({
  action,
  workspaces,
  preferences,
  onChange,
  onClose,
  onNotice,
}: Props & {
  action: Action;
  onChange: (token: PersonalToken) => void;
  onClose: () => void;
}) {
  const original = action.type === 'edit' ? action.token : undefined;
  const { restored } = action;
  const [name, setName] = useState(restored?.name ?? original?.name ?? '');
  const [ids, setIds] = useState<string[] | null>(
    restored ? restored.ids : (original?.workspace_ids ?? null),
  );
  const [limitIP, setLimitIP] = useState(restored?.limitIP ?? !!original?.ip_allowlist);
  const [draft, setDraft] = useState(
    restored?.addresses ?? original?.ip_allowlist?.join('\n') ?? '',
  );
  const addresses = [...new Set(draft.split(/[\s,]+/).filter(Boolean))];
  const tooManyAddresses = addresses.length > 100;
  const ip_allowlist = limitIP ? addresses : null;
  const editing = action.type === 'create' || action.type === 'edit';
  const [permission, setPermission] = useState<PersonalToken['permission']>(
    restored?.permission ?? original?.permission ?? 'read',
  );
  const [period, setPeriod] = useState(restored?.period ?? '90');
  const [custom, setCustom] = useState(restored?.custom ?? '');
  const [secret, setSecret] = useState('');
  const [copied, setCopied] = useState(false);
  const { busy, error, perform, resetFeedback } = useActionFeedback();
  const revoke = action.type === 'revoke';
  const title = {
    edit: 'Edit token',
    create: 'Generate new token',
    regenerate: 'Regenerate token',
    revoke: 'Revoke token',
  }[action.type];

  const tokenName = name.trim();
  const nameChanged = original && tokenName !== original.name;
  const permissionChanged = original && permission !== original.permission;
  const workspacesChanged = original && !sameSelection(ids, original.workspace_ids);
  const addressesChanged = original && !sameSelection(ip_allowlist, original.ip_allowlist);
  const unchanged =
    original && !nameChanged && !permissionChanged && !workspacesChanged && !addressesChanged;

  function toggleWorkspace(id: string, checked: boolean) {
    if (!ids) return;
    const next = checked ? [...ids, id] : ids.filter((key) => key !== id);
    // A workspace may have been deleted since this token was issued.
    setIds(next.filter((key) => workspaces.some((workspace) => workspace.id === key)));
  }

  const [recent, setRecent] = useState(
    () => (!restored || restored.returned) && remainingVerificationMs() > 0,
  );
  const scope = JSON.stringify([permission, ids, ip_allowlist]);
  const [challenge, setChallenge] = useState(restored && !recent ? scope : '');
  useEffect(() => {
    const timer = window.setTimeout(() => setRecent(false), remainingVerificationMs());
    return () => window.clearTimeout(timer);
  }, []);

  // The server resolves CIDR containment and any concurrent changes under the account lock.
  const levels = Object.keys(permissions);
  const allowedIds = original?.workspace_ids;
  const sensitive =
    action.type === 'create' ||
    action.type === 'regenerate' ||
    (original &&
      (levels.indexOf(permission) > levels.indexOf(original.permission) ||
        (allowedIds && (!ids || ids.some((id) => !allowedIds.includes(id)))) ||
        (original.ip_allowlist && !limitIP)));
  const verify = !revoke && (challenge === scope || (sensitive && !recent));

  function submit() {
    void perform(async () => {
      if (verify && action.type !== 'revoke') {
        await verifyTokenAction({
          type: action.type,
          tokenId: action.type === 'create' ? undefined : action.token.id,
          name,
          permission,
          ids,
          limitIP,
          addresses: draft,
          period,
          custom,
        });
        return;
      }
      try {
        await save();
      } catch (err) {
        if (!(err instanceof ReauthenticationRequired)) throw err;
        setChallenge(scope);
        setRecent(false);
      }
    });
  }

  async function save() {
    if (original) {
      const updated = await api.editToken(original.id, {
        name: nameChanged ? tokenName : undefined,
        permission: permissionChanged ? permission : undefined,
        ip_allowlist: addressesChanged ? ip_allowlist : undefined,
        workspace_ids: workspacesChanged ? ids : undefined,
      });
      onChange(updated);
      onClose();
      onNotice('Token updated.');
      return;
    }
    if (action.type === 'revoke') {
      await api.revokeToken(action.token.id);
      onChange(action.token);
      onClose();
      onNotice('Token revoked.');
      return;
    }
    const expires_at =
      period === 'never'
        ? null
        : period === 'custom'
          ? custom + 'T23:59:59Z'
          : new Date(Date.now() + Number(period) * millisecondsPerDay).toISOString();
    const issued =
      action.type === 'create'
        ? await api.createToken({
            name: tokenName,
            permission,
            expires_at,
            workspace_ids: ids,
            ip_allowlist,
          })
        : await api.regenerateToken(action.token.id, expires_at);
    onChange(issued.token);
    setSecret(issued.secret);
  }
  return (
    <Modal
      title={secret ? 'Copy your token' : title}
      busy={busy}
      error={error}
      onDismissError={resetFeedback}
      onClose={onClose}
      description={
        secret
          ? "Save this token now. You won't be able to view it again."
          : action.type === 'edit'
            ? 'Changes take effect immediately. The token secret stays the same.'
            : action.type !== 'create' && (
                <>
                  The current token for <strong>{action.token.name}</strong> will stop working
                  immediately.
                </>
              )
      }
    >
      {secret ? (
        <>
          <code className="token-secret">{secret}</code>
          <div className="modal-actions">
            <button
              className="button secondary"
              autoFocus
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  try {
                    await navigator.clipboard.writeText(secret);
                  } catch {
                    throw new Error('Select and copy the token manually.');
                  }
                  setCopied(true);
                })
              }
            >
              <Copy size={16} />
              {copied ? 'Copied' : 'Copy token'}
            </button>
            <button className="button primary" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      ) : (
        <ValidatedForm onSubmit={submit} className="modal-editor-form">
          {!revoke && (
            <fieldset className="editor-fields" disabled={busy}>
              {editing && (
                <>
                  <label>
                    Token name
                    <input
                      required
                      data-autofocus
                      value={name}
                      onChange={(e) => setName(inputText(e.target, 60))}
                      placeholder="Morning report"
                    />
                  </label>
                  <div className="token-field">
                    <label>
                      Permission
                      <FieldSelect
                        aria-describedby="token-permission-hint"
                        value={permission}
                        onChange={(e) =>
                          setPermission(e.target.value as PersonalToken['permission'])
                        }
                      >
                        <SelectOptions labels={permissions} />
                      </FieldSelect>
                    </label>
                    <small id="token-permission-hint" className="repeat-preview">
                      {details[permission]}
                    </small>
                  </div>
                  <div className="token-field">
                    <label>
                      Workspace access
                      <FieldSelect
                        value={ids === null ? 'all' : 'selected'}
                        onChange={(e) => setIds(e.target.value === 'all' ? null : [])}
                      >
                        <option value="all">All workspaces</option>
                        <option value="selected">Selected workspaces</option>
                      </FieldSelect>
                    </label>
                    {permission === 'full' && (
                      <small className="repeat-preview">
                        {ids === null
                          ? 'This token can also create, edit and delete workspaces and tags.'
                          : 'This token can manage tasks only in the selected workspaces. It cannot manage workspaces or tags.'}
                      </small>
                    )}
                    {ids !== null && (
                      <div className="token-scope">
                        {workspaces.map((w) => (
                          <label key={w.id}>
                            <input
                              type="checkbox"
                              checked={ids.includes(w.id)}
                              onChange={(e) => toggleWorkspace(w.id, e.target.checked)}
                            />
                            {w.name}
                          </label>
                        ))}
                        <small className="repeat-preview">
                          {ids.length === 0
                            ? 'Choose at least one workspace.'
                            : `${ids.length} ${ids.length === 1 ? 'workspace' : 'workspaces'} selected`}
                        </small>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    className="account-switch"
                    aria-checked={limitIP}
                    onClick={() => setLimitIP(!limitIP)}
                  >
                    Limit access by IP address
                  </button>
                  {limitIP && (
                    <div className="token-field">
                      <label>
                        Allowed IP addresses and networks
                        <textarea
                          rows={4}
                          value={draft}
                          aria-invalid={tooManyAddresses || undefined}
                          aria-describedby={tooManyAddresses ? 'token-ip-error' : undefined}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder={'192.0.2.18\n198.51.100.0/28'}
                          onChange={(event) => setDraft(event.target.value)}
                        />
                      </label>
                      {tooManyAddresses && (
                        <small id="token-ip-error" role="alert">
                          Use up to 100 entries.
                        </small>
                      )}
                    </div>
                  )}
                </>
              )}
              {action.type !== 'edit' && (
                <>
                  <label>
                    Expiration
                    <FieldSelect value={period} onChange={(e) => setPeriod(e.target.value)}>
                      <option value="7">7 days</option>
                      <option value="30">30 days</option>
                      <option value="90">90 days</option>
                      <option value="365">1 year</option>
                      <option value="never">Never</option>
                      <option value="custom">Custom date</option>
                    </FieldSelect>
                  </label>
                  {period === 'custom' && (
                    <div className="token-field">
                      <DatePicker
                        label="Expiration date"
                        required
                        value={custom}
                        onChange={setCustom}
                        preferences={preferences}
                        min={todayInTimezone('UTC')}
                      />
                      <small className="repeat-preview">
                        Expires at the end of the selected day in UTC.
                      </small>
                    </div>
                  )}
                </>
              )}
            </fieldset>
          )}
          {(verify || (restored && recent)) && (
            <div className="token-verification" role="status">
              {verify ? <ShieldCheck size={22} /> : <CircleCheck size={22} />}
              <div>
                <strong>{verify ? 'Verify your identity' : 'Identity verified'}</strong>
                {verify
                  ? "Sign in again to continue. We'll keep your settings."
                  : "You won't need to verify again for 5 minutes."}
              </div>
            </div>
          )}
          <div className="modal-actions">
            <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <SubmitButton
              className={editing || verify ? 'button primary' : 'button danger'}
              disabled={
                busy ||
                (editing &&
                  (unchanged ||
                    !tokenName ||
                    ids?.length === 0 ||
                    (limitIP && (!addresses.length || tooManyAddresses))))
              }
            >
              {verify ? (
                busy ? (
                  'Redirecting…'
                ) : (
                  <>
                    Verify identity <ArrowRight size={16} />
                  </>
                )
              ) : busy ? (
                'Saving…'
              ) : action.type === 'edit' ? (
                'Save changes'
              ) : (
                title
              )}
            </SubmitButton>
          </div>
        </ValidatedForm>
      )}
    </Modal>
  );
}
