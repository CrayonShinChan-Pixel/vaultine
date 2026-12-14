import * as React from 'react';
import {
  Database, LayoutDashboard, HardDrive, KeyRound, Moon, Sun, Copy, Check, Trash2,
  Search, Plus, LogOut, X, PanelLeftClose, PanelLeftOpen,
  ChevronRight, ChevronsUpDown, Folder, FolderPlus, File, FileText, FileCode,
  FileArchive, FileAudio, FileVideo, FileImage, FileSpreadsheet, Upload, Download,
  Pencil, Info, RefreshCw, ArrowUp, Ellipsis, TriangleAlert, Lock, Boxes, Layers,
  Users, Settings, History, ShieldCheck, Clock, RotateCcw, UserPlus, Eye, EyeOff,
  BookOpen, Link2, Tags, Globe, Archive, ScrollText, KeySquare, Bell, CopyCheck,
  ScanSearch, Recycle, Share2, ChartColumn, Menu, FolderDown, FolderInput,
  Snowflake, Gauge, Table as TableIcon, Play, ArrowRightLeft, Flame,
  ArchiveRestore, Keyboard, ListChecks,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel,
  SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem,
  SidebarProvider,
} from '@/components/ui/sidebar';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuGroup, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { Progress } from '@/components/ui/progress';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { Label } from '@/components/ui/label';
import {
  Pagination, PaginationContent, PaginationItem, PaginationLink,
  PaginationNext, PaginationPrevious,
} from '@/components/ui/pagination';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Toaster } from '@/components/ui/sonner';
import { toast } from 'sonner';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
  api, bucketPath, downloadObject, uploadObject, getToken, setToken,
  previewBlob, batchDownloadZip, bucketBackupZip, exportConfigJson,
  folderDownloadZip, auditExportCsv, listResumeUploads, abandonResumeUpload,
  isArchivedClass, isRestored, storageClassLabel,
  MULTIPART_THRESHOLD, UNAUTHORIZED_EVENT,
  type User, type Stats, type Bucket, type ObjectItem, type ObjectList,
  type ObjectDetail, type AccessKey, type CreatedAccessKey,
  type Role, type ManagedUser, type VersioningStatus, type LifecycleRule,
  type ObjectVersion, type KeyPermission, type BucketConfig, type AuditItem,
  type UsagePoint, type SearchItem, type RecycleItem, type PresignedLink,
  type FolderOpResult, type MigrateJob, type SelectResult, type ResumeRecord,
} from '@/lib/api';
import { cn, fmtSize, fmtNum, fmtDate } from '@/lib/utils';
import {
  AdminExtras, BatchJobsDialog, ImageTools, InlinePreview,
  ObjectThumb, ReplicationStatusLine, RestoreZipDialog, ShortcutHelpDialog,
  TextEditor, isImageKey, isTextKey,
} from '@/batch3';

/*
 * Visual system (ui-frontend-craft): object browser modelled on MinIO
 * Console, console chrome on Linear; tokens in styles.css (pureai ramp,
 * copied from image-host). No hardcoded hex / palette classes — variables only.
 * Detail text >=14px, touch targets >=44px on mobile, inputs 16px on mobile
 * (inherited from the reused shadcn/Base UI components).
 */

// ---------- theme / routing ----------

function useTheme() {
  const [dark, setDark] = React.useState(() => {
    const saved = localStorage.getItem('os-theme');
    return saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('os-theme', dark ? 'dark' : 'light');
  }, [dark]);
  return { dark, toggle: () => setDark((d) => !d) };
}

interface ObjectMenuItem {
  label: string; icon?: React.ReactNode; danger?: boolean; onClick: () => void;
}

type Route =
  | { name: 'login' }
  | { name: 'dashboard' }
  | { name: 'buckets' }
  | { name: 'bucket'; bucket: string; prefix: string }
  | { name: 'bucket-settings'; bucket: string; tab: string }
  | { name: 'access-keys' }
  | { name: 'search'; bucket: string }
  | { name: 'recycle' }
  | { name: 'share-links' }
  | { name: 'lens' }
  | { name: 'users' }
  | { name: 'docs' }
  | { name: 'audit' }
  | { name: 'settings' };

function parseHash(): Route {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const [path, query = ''] = raw.split('?');
  const seg = path.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  if (seg[0] === 'login') return { name: 'login' };
  if (seg[0] === 'buckets' && seg[1] && seg[2] === 'settings') {
    return { name: 'bucket-settings', bucket: seg[1], tab: new URLSearchParams(query).get('tab') ?? 'versioning' };
  }
  if (seg[0] === 'buckets' && seg[1]) {
    return { name: 'bucket', bucket: seg[1], prefix: new URLSearchParams(query).get('prefix') ?? '' };
  }
  if (seg[0] === 'buckets') return { name: 'buckets' };
  if (seg[0] === 'access-keys') return { name: 'access-keys' };
  if (seg[0] === 'search') {
    return { name: 'search', bucket: new URLSearchParams(query).get('bucket') ?? '' };
  }
  if (seg[0] === 'recycle') return { name: 'recycle' };
  if (seg[0] === 'share-links') return { name: 'share-links' };
  if (seg[0] === 'lens') return { name: 'lens' };
  if (seg[0] === 'users') return { name: 'users' };
  if (seg[0] === 'docs') return { name: 'docs' };
  if (seg[0] === 'audit') return { name: 'audit' };
  if (seg[0] === 'settings') return { name: 'settings' };
  return { name: 'dashboard' };
}

const go = (hash: string) => {
  if (window.location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else window.location.hash = hash;
};
const bucketHash = (bucket: string, prefix = '') =>
  `#/buckets/${encodeURIComponent(bucket)}${prefix ? `?prefix=${encodeURIComponent(prefix)}` : ''}`;
const bucketSettingsHash = (bucket: string, tab = 'versioning') =>
  `#/buckets/${encodeURIComponent(bucket)}/settings?tab=${encodeURIComponent(tab)}`;

// ---------- v2 shared labels ----------

const ROLE_LABEL: Record<Role, string> = { admin: '管理员', user: '普通用户' };
const VERSIONING_LABEL: Record<VersioningStatus, string> = {
  disabled: '版本控制未启用', enabled: '版本控制已启用', suspended: '版本控制已暂停',
};
const PERMISSION_LABEL: Record<KeyPermission, string> = {
  full: '全权限', readonly: '只读', readwrite: '读写',
};

function VersioningBadge({ status }: { status?: VersioningStatus }) {
  if (!status || status === 'disabled') {
    return <Badge variant="outline">版本未启用</Badge>;
  }
  return status === 'enabled'
    ? <Badge variant="secondary"><History />版本已启用</Badge>
    : <Badge variant="outline"><History />版本已暂停</Badge>;
}

/** Labelled select reusing the shadcn/Base UI Select (dropdown = trigger width). */
function FormSelect<T extends string>({ id, label, value, onChange, options, hint }: {
  id: string; label: string; value: T; onChange: (v: T) => void;
  options: { value: T; label: string }[]; hint?: string;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select items={options} value={value} onValueChange={(v) => v && onChange(v as T)}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
        </SelectContent>
      </Select>
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
}

// ---------- small shared pieces ----------

function CopyBtn({ text, label, className }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = React.useState(false);
  return (
    <Button variant="outline" size="sm" className={className} onClick={async () => {
      try { await navigator.clipboard.writeText(text); } catch {
        const ta = document.createElement('textarea');
        ta.value = text; document.body.appendChild(ta);
        ta.select(); document.execCommand('copy'); ta.remove();
      }
      setDone(true); setTimeout(() => setDone(false), 1500);
    }}>
      {done ? <Check /> : <Copy />}{done ? '已复制' : (label ?? '复制')}
    </Button>
  );
}

function SecretRow({ label, value }: { label: string; value: string }) {
  const [done, setDone] = React.useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="secondary" className="min-w-24 shrink-0 justify-center">{label}</Badge>
      <InputGroup className="h-11 min-w-0 flex-1 basis-56 sm:h-9">
        <InputGroupInput readOnly value={value} aria-label={label}
          onFocus={(e) => e.target.select()} className="font-mono text-base sm:text-sm" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton size="sm" className="min-h-9 px-2" onClick={async () => {
            try { await navigator.clipboard.writeText(value); } catch {
              const ta = document.createElement('textarea');
              ta.value = value; document.body.appendChild(ta);
              ta.select(); document.execCommand('copy'); ta.remove();
            }
            setDone(true); setTimeout(() => setDone(false), 1500);
          }}>
            {done ? <Check /> : <Copy />}{done ? '已复制' : '复制'}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Alert variant="destructive" className="px-4 py-3">
      <TriangleAlert className="size-5" />
      <AlertTitle className="text-[0.9375rem]">出错了</AlertTitle>
      <AlertDescription className="text-[0.9375rem]">{message}</AlertDescription>
      {onRetry && (
        <AlertAction>
          <Button variant="outline" size="sm" onClick={onRetry}><RefreshCw />重试</Button>
        </AlertAction>
      )}
    </Alert>
  );
}

/** Inline form/page error text as a destructive Alert. */
function ErrorText({ children }: { children: React.ReactNode }) {
  return (
    <Alert variant="destructive">
      <TriangleAlert />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

function EmptyState({ icon, title, desc, action }: {
  icon: React.ReactNode; title: string; desc: string; action?: React.ReactNode;
}) {
  return (
    <Empty className="bg-card border px-4 py-14">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="size-11 [&_svg]:size-7">{icon}</EmptyMedia>
        <EmptyTitle className="text-base">{title}</EmptyTitle>
        <EmptyDescription className="max-w-[55ch]">{desc}</EmptyDescription>
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="bg-card space-y-3 rounded-lg border px-4 py-4" aria-label="加载中">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-6" style={{ width: `${92 - i * 9}%` }} />
      ))}
    </div>
  );
}

/** Success notice rendered as a Sonner toast (replaces inline status text). */
function useNoticeToast(notice: string) {
  const last = React.useRef('');
  React.useEffect(() => {
    if (notice && notice !== last.current) {
      last.current = notice;
      toast.success(notice);
    }
    if (!notice) last.current = '';
  }, [notice]);
}

/** Confirm dialog; onConfirm may throw — the error stays inside the dialog. */
function ConfirmDialog({ open, title, desc, confirmLabel, onClose, onConfirm }: {
  open: boolean; title: string; desc: React.ReactNode; confirmLabel: string;
  onClose: () => void; onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  React.useEffect(() => { if (open) { setErr(''); setBusy(false); } }, [open ]);
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-[0.9375rem] leading-relaxed">{desc}</AlertDialogDescription>
        </AlertDialogHeader>
        {err && <ErrorText>{err}</ErrorText>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy} render={<Button variant="outline" />}>取消</AlertDialogCancel>
          <AlertDialogAction disabled={busy}
            render={<Button variant="destructive" />}
            onClick={async (e) => {
              e.preventDefault();
              setBusy(true); setErr('');
              try { await onConfirm(); onClose(); }
              catch (e2) { setErr((e2 as Error).message); }
              finally { setBusy(false); }
            }}>
            {busy && <Spinner />}{confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function PageHead({ title, desc, actions }: { title: string; desc?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-col gap-3 sm:mb-5 sm:flex-row sm:flex-wrap sm:items-end">
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-xl font-semibold tracking-tight sm:text-2xl">{title}</h2>
        {desc && <p className="text-muted-foreground mt-1 text-sm leading-relaxed break-words">{desc}</p>}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 max-sm:[&>button]:flex-1">{actions}</div>
      )}
    </div>
  );
}

function Pager({ total, page, pageSize, onPage }: {
  total: number; page: number; pageSize: number; onPage: (p: number) => void;
}) {
  if (total <= pageSize) return null;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const pages = Array.from({ length: pageCount }, (_, i) => i)
    .filter((i) => i === 0 || i === pageCount - 1 || Math.abs(i - page) <= 1);
  return (
    <Pagination aria-label="分页">
      <PaginationContent className="flex-wrap justify-center gap-1">
        <PaginationItem>
          <PaginationPrevious href="#" text="上一页" aria-label="上一页"
            aria-disabled={page <= 0}
            className={page <= 0 ? 'pointer-events-none opacity-50' : 'min-h-11 sm:min-h-9'}
            onClick={(e) => { e.preventDefault(); if (page > 0) onPage(page - 1); }} />
        </PaginationItem>
        {pages.map((i, idx) => (
          <React.Fragment key={i}>
            {idx > 0 && pages[idx - 1] < i - 1 && (
              <PaginationItem><span className="text-muted-foreground px-1">…</span></PaginationItem>
            )}
            <PaginationItem>
              <PaginationLink href="#" isActive={i === page} aria-label={`第 ${i + 1} 页`}
                className="size-11 sm:size-9"
                onClick={(e) => { e.preventDefault(); onPage(i); }}>
                {i + 1}
              </PaginationLink>
            </PaginationItem>
          </React.Fragment>
        ))}
        <PaginationItem>
          <span className="text-muted-foreground px-2 text-sm tabular-nums">
            共 {fmtNum(total)} 条
          </span>
        </PaginationItem>
        <PaginationItem>
          <PaginationNext href="#" text="下一页" aria-label="下一页"
            aria-disabled={page >= pageCount - 1}
            className={page >= pageCount - 1 ? 'pointer-events-none opacity-50' : 'min-h-11 sm:min-h-9'}
            onClick={(e) => { e.preventDefault(); if (page < pageCount - 1) onPage(page + 1); }} />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}

/** Storage-class badge; standard objects stay unbadged in lists. */
function StorageClassBadge({ sc, restored, always }: {
  sc?: string | null; restored?: boolean; always?: boolean;
}) {
  if (!sc && !always) return null;
  if (!isArchivedClass(sc)) {
    return always ? <Badge variant="outline">标准存储</Badge> : null;
  }
  return (
    <Badge variant="secondary">
      <Snowflake />{storageClassLabel(sc)}{restored ? ' · 已解冻' : ' · 未解冻'}
    </Badge>
  );
}

const ARCHIVED_HINT = '该对象处于归档存储且尚未解冻，请先在对象详情里解冻后再下载。';

/** Bucket filter select shared by search / recycle / lens / dashboard. */
function BucketFilterSelect({ id, value, onChange, buckets, allLabel }: {
  id: string; value: string; onChange: (v: string) => void;
  buckets: Bucket[]; allLabel?: string;
}) {
  return (
    <Select
      items={[
        { value: '', label: allLabel ?? '全部桶' },
        ...buckets.map((b) => ({ value: b.name, label: b.name })),
      ]}
      value={value}
      onValueChange={(v) => onChange(v ?? '')}
    >
      <SelectTrigger id={id} className="w-full sm:w-52" aria-label="选择存储桶">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="">{allLabel ?? '全部桶'}</SelectItem>
        {buckets.map((b) => <SelectItem key={b.name} value={b.name}>{b.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

const useBucketOptions = () => {
  const [buckets, setBuckets] = React.useState<Bucket[]>([]);
  React.useEffect(() => {
    let alive = true;
    api<Bucket[]>('/api/buckets')
      .then((b) => { if (alive) setBuckets(b); })
      .catch(() => { if (alive) setBuckets([]); });
    return () => { alive = false; };
  }, []);
  return buckets;
};

// ---------- login ----------

function LoginPage({ dark, onToggleTheme, onLogin, oidcError }: {
  dark: boolean; onToggleTheme: () => void; onLogin: (u: User) => void;
  oidcError?: string;
}) {
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [totpCode, setTotpCode] = React.useState('');
  const [needTotp, setNeedTotp] = React.useState(false);
  const [err, setErr] = React.useState(oidcError ?? '');
  const [busy, setBusy] = React.useState(false);
  const [oidcEnabled, setOidcEnabled] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    api<{ enabled: boolean }>('/api/auth/oidc/config')
      .then((d) => { if (alive) setOidcEnabled(!!d.enabled); })
      .catch(() => { if (alive) setOidcEnabled(false); });
    return () => { alive = false; };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const data = await api<{ token: string; user: User }>('/api/auth/login', {
        method: 'POST',
        body: { username: username.trim(), password, totp_code: totpCode.trim() || undefined },
      });
      setToken(data.token);
      onLogin(data.user);
    } catch (ex) {
      const msg = (ex as Error).message;
      if (msg.includes('totp_required')) {
        setNeedTotp(true);
        setErr(totpCode ? '两步验证码不正确，请重试' : '该账号已启用两步验证，请输入验证器 6 位验证码');
      } else if (msg.includes('locked until')) {
        setErr('失败次数过多，账号已临时锁定 15 分钟，请稍后再试');
      } else {
        setErr(msg);
      }
    } finally { setBusy(false); }
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between px-4 py-3 sm:px-6">
        <span className="flex min-h-11 items-center gap-2.5 font-semibold tracking-tight">
          <span className="bg-primary text-primary-foreground flex size-8 items-center justify-center rounded-md">
            <Database className="size-4.5" />
          </span>
          ObjectStore
        </span>
        <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" onClick={onToggleTheme} aria-label="切换深浅色">
          {dark ? <Sun /> : <Moon />}
        </Button>} /><TooltipContent>切换深浅色</TooltipContent></Tooltip>
      </header>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-8">
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">登录控制台</CardTitle>
            <CardDescription className="text-[0.9375rem] leading-relaxed">
              登录后管理存储桶、对象与 Access Key。普通用户只能看到自己的桶与密钥；未登录无法查看任何数据。
            </CardDescription>
          </CardHeader>
          <form onSubmit={submit}>
            <CardContent className="space-y-4">
              <Field>
                <FieldLabel htmlFor="login-username">用户名</FieldLabel>
                <Input id="login-username" value={username} onChange={(e) => setUsername(e.target.value)}
                  placeholder="用户名" autoComplete="username" autoFocus required />
              </Field>
              <Field>
                <FieldLabel htmlFor="login-password">密码</FieldLabel>
                <Input id="login-password" type="password" value={password}
                  onChange={(e) => setPassword(e.target.value)} placeholder="密码"
                  autoComplete="current-password" required />
              </Field>
              {needTotp && (
                <Field>
                  <FieldLabel htmlFor="login-totp">两步验证码</FieldLabel>
                  <Input id="login-totp" value={totpCode} inputMode="numeric" autoComplete="one-time-code"
                    maxLength={6} placeholder="验证器 6 位数字" autoFocus
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))} />
                </Field>
              )}
              {err && <ErrorText>{err}</ErrorText>}
            </CardContent>
            <CardFooter className="mt-2 flex-col gap-2.5">
              <Button type="submit" size="lg" className="w-full" disabled={busy || !username.trim() || !password}>
                {busy && <Spinner />}登录控制台
              </Button>
              {oidcEnabled && (
                <Button type="button" variant="outline" size="lg" className="w-full"
                  onClick={() => { window.location.href = '/api/auth/oidc/login'; }}>
                  <Globe />使用 SSO 登录
                </Button>
              )}
            </CardFooter>
          </form>
        </Card>
        <p className="text-muted-foreground mt-4 text-center text-sm leading-relaxed">
          S3 兼容对象存储 · path-style 接口与管理端同端口
        </p>
      </main>
    </div>
  );
}

// ---------- dashboard ----------

function UsageChart({ points }: { points: UsagePoint[] }) {
  if (points.length === 0) {
    return <p className="text-muted-foreground text-sm leading-relaxed">暂无快照数据（每小时记录一次，重启后会补一条）。</p>;
  }
  const w = 720; const h = 160; const pad = 8;
  const max = Math.max(...points.map((p) => p.total_bytes), 1);
  const coords = points.map((p, i) => {
    const x = points.length === 1 ? w / 2 : pad + (i / (points.length - 1)) * (w - pad * 2);
    const y = h - pad - (p.total_bytes / max) * (h - pad * 2);
    return [x, y] as const;
  });
  const line = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const first = points[0]; const last = points[points.length - 1];
  return (
    <div className="space-y-2">
      <svg viewBox={`0 0 ${w} ${h}`} className="h-40 w-full" role="img"
        aria-label={`用量趋势，当前 ${fmtSize(last.total_bytes)}`}>
        <polyline points={`${pad},${h - pad} ${line} ${w - pad},${h - pad}`}
          fill="var(--muted)" stroke="none" />
        <polyline points={line} fill="none" stroke="var(--foreground)" strokeWidth="2"
          strokeLinejoin="round" strokeLinecap="round" />
        {coords.length <= 60 && coords.map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r="2.5" fill="var(--foreground)" />
        ))}
      </svg>
      <p className="text-muted-foreground flex flex-wrap justify-between gap-2 text-sm tabular-nums">
        <span>{fmtDate(first.created_at)} · {fmtSize(first.total_bytes)}</span>
        <span>峰值 {fmtSize(max)}</span>
        <span>{fmtDate(last.created_at)} · {fmtSize(last.total_bytes)} · {fmtNum(last.objects)} 个对象</span>
      </p>
    </div>
  );
}

function DashboardPage() {
  const [stats, setStats] = React.useState<Stats | null>(null);
  const [history, setHistory] = React.useState<UsagePoint[]>([]);
  const [historyBucket, setHistoryBucket] = React.useState('');
  const [historyErr, setHistoryErr] = React.useState('');
  const [buckets, setBuckets] = React.useState<Bucket[] | null>(null);
  const [err, setErr] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [resumeCount] = React.useState(() => listResumeUploads().length);

  const loadHistory = React.useCallback(async (bucket: string) => {
    setHistoryErr('');
    try {
      const q = new URLSearchParams({ days: '30' });
      if (bucket) q.set('bucket', bucket);
      setHistory(await api<UsagePoint[]>(`/api/stats/history?${q}`));
    } catch (e) {
      setHistory([]);
      setHistoryErr(bucket
        ? `桶「${bucket}」的趋势加载失败：${(e as Error).message}`
        : (e as Error).message);
    }
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const [s, b] = await Promise.all([
        api<Stats>('/api/stats'), api<Bucket[]>('/api/buckets'),
      ]);
      setStats(s); setBuckets(b);
      await loadHistory(historyBucket);
    } catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  }, [historyBucket, loadHistory]);
  React.useEffect(() => { load(); }, [load ]);

  const cards = stats ? [
    { label: '存储桶', value: fmtNum(stats.buckets), sub: 'Buckets', icon: <HardDrive /> },
    { label: '对象总数', value: fmtNum(stats.objects), sub: 'Objects', icon: <Layers /> },
    { label: '总容量', value: fmtSize(stats.total_bytes), sub: `${fmtNum(stats.total_bytes)} B`, icon: <Database /> },
    { label: 'Access Key', value: fmtNum(stats.access_keys), sub: 'S3 访问密钥', icon: <KeyRound /> },
  ] : [];

  return (
    <div className="space-y-5">
      <PageHead title="仪表盘" desc="对象存储总览：桶、对象与容量。"
        actions={<Button variant="outline" onClick={load} disabled={loading}>
          <RefreshCw className={loading ? 'animate-spin' : ''} />刷新
        </Button>} />
      {err && <ErrorBanner message={err} onRetry={load} />}
      {loading && !stats
        ? <SkeletonRows rows={3} />
        : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
              {cards.map((c) => (
                <Card key={c.label} className="gap-2 py-4 sm:py-5">
                  <CardContent className="space-y-1.5">
                    <p className="text-muted-foreground flex items-center gap-2 text-sm font-medium [&_svg]:size-4.5">
                      {c.icon}{c.label}
                    </p>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums sm:text-[1.75rem]">{c.value}</p>
                    <p className="text-muted-foreground truncate text-sm tabular-nums">{c.sub}</p>
                  </CardContent>
                </Card>
              ))}
            </div>

            {resumeCount > 0 && (
              <Alert className="px-4 py-3">
                <Upload className="size-5" />
                <AlertTitle className="text-[0.9375rem]">未完成的分片上传</AlertTitle>
                <AlertDescription className="text-[0.9375rem]">
                  有 {resumeCount} 个未完成的分片上传可断点续传，进入对应存储桶后在横幅里选择原文件继续。
                </AlertDescription>
                <AlertAction>
                  <Button variant="outline" size="sm" onClick={() => go('#/buckets')}>去存储桶</Button>
                </AlertAction>
              </Alert>
            )}

            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <CardTitle className="text-base">用量趋势（近 30 天）</CardTitle>
                    <CardDescription className="text-[0.9375rem] leading-relaxed">
                      每小时快照一次{historyBucket ? <>桶「{historyBucket}」的</> : '总'}容量与对象数。
                    </CardDescription>
                  </div>
                  <BucketFilterSelect id="history-bucket" value={historyBucket}
                    buckets={buckets ?? []} allLabel="全部桶（总用量）"
                    onChange={setHistoryBucket} />
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                {historyErr && <ErrorText>{historyErr}</ErrorText>}
                <UsageChart points={history} />
              </CardContent>
            </Card>

            <section aria-label="桶列表概览">
              <div className="mb-3 flex items-center gap-3">
                <h3 className="flex-1 text-base font-semibold">存储桶概览</h3>
                <Button variant="ghost" size="sm" onClick={() => go('#/buckets')}>
                  管理存储桶<ChevronRight />
                </Button>
              </div>
              {buckets && buckets.length === 0
                ? <EmptyState icon={<HardDrive />} title="还没有存储桶"
                    desc="先创建一个桶，再往里面上传对象。也可以用 S3 客户端通过 Access Key 创建。"
                    action={<Button onClick={() => go('#/buckets')}><Plus />去创建存储桶</Button>} />
                : (
                  <div className="bg-card overflow-hidden rounded-lg border">
                    {(buckets ?? []).map((b) => (
                      <Button key={b.name} type="button" variant="ghost" onClick={() => go(bucketHash(b.name))}
                        className="hover:bg-muted/50 flex h-auto min-h-14 w-full items-center justify-start gap-3 rounded-none border-b px-4 py-3 text-left whitespace-normal last:border-b-0">
                        <HardDrive className="text-muted-foreground size-5 shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[0.9375rem] font-medium">{b.name}</span>
                          <span className="text-muted-foreground block text-sm tabular-nums">
                            {fmtNum(b.object_count)} 个对象 · {fmtSize(b.total_bytes)}
                            {b.owner && <> · 所有者 {b.owner}</>}
                          </span>
                        </span>
                        <span className="hidden shrink-0 sm:block"><VersioningBadge status={b.versioning} /></span>
                        <span className="text-muted-foreground hidden text-sm tabular-nums md:block">{fmtDate(b.created_at)}</span>
                        <ChevronRight className="text-muted-foreground size-4 shrink-0" />
                      </Button>
                    ))}
                  </div>
                )}
            </section>
          </>
        )}
    </div>
  );
}

// ---------- buckets ----------

/** S3 bucket naming rules, checked client-side for instant feedback. */
export function bucketNameError(name: string): string {
  if (!name) return '请输入桶名';
  if (name.length < 3 || name.length > 63) return '桶名长度须为 3–63 个字符';
  if (!/^[a-z0-9.-]+$/.test(name)) return '只能包含小写字母、数字、连字符（-）和点（.）';
  if (!/^[a-z0-9]/.test(name) || !/[a-z0-9]$/.test(name)) return '须以小写字母或数字开头和结尾';
  if (name.includes('..')) return '不能包含连续的点（..）';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) return '不能是 IP 地址形式';
  return '';
}

function BucketsPage({ isAdmin }: { isAdmin: boolean }) {
  const [buckets, setBuckets] = React.useState<Bucket[] | null>(null);
  const [err, setErr] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [name, setName] = React.useState('');
  const [touched, setTouched] = React.useState(false);
  const [createErr, setCreateErr] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [deleting, setDeleting] = React.useState<Bucket | null>(null);
  const [migrating, setMigrating] = React.useState<Bucket | null>(null);
  const [storagePrefix, setStoragePrefix] = React.useState('/opt/object-store/data/objects');

  React.useEffect(() => {
    api<{ storage_prefix: string }>('/api/admin/settings')
      .then((d) => setStoragePrefix(d.storage_prefix)).catch(() => {});
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try { setBuckets(await api<Bucket[]>('/api/buckets')); }
    catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  }, []);
  React.useEffect(() => { load(); }, [load ]);

  const nameErr = bucketNameError(name.trim());
  const create = async () => {
    setTouched(true);
    if (nameErr) return;
    setBusy(true); setCreateErr('');
    try {
      await api<{ name: string }>('/api/buckets', { method: 'POST', body: { name: name.trim() } });
      setCreateOpen(false); setName(''); setTouched(false);
      await load();
    } catch (e) { setCreateErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <PageHead title="存储桶" desc="桶是对象的容器，名称在 S3 接口中即 path-style 路径第一段。"
        actions={<>
          <Button variant="outline" onClick={load} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />刷新
          </Button>
          <Button onClick={() => { setCreateErr(''); setTouched(false); setCreateOpen(true); }}>
            <Plus />新建桶
          </Button>
        </>} />
      {err && <ErrorBanner message={err} onRetry={load} />}
      {loading && !buckets
        ? <SkeletonRows />
        : buckets && buckets.length === 0
          ? <EmptyState icon={<HardDrive />} title="还没有存储桶"
              desc="创建一个桶后，就能在对象浏览器里上传文件，或用 S3 客户端接入。"
              action={<Button onClick={() => setCreateOpen(true)}><Plus />新建桶</Button>} />
          : (
            <Card className="gap-0 overflow-hidden py-0">
              <Table className="max-sm:table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">名称</TableHead>
                    <TableHead className="hidden md:table-cell">所有者</TableHead>
                    <TableHead className="hidden sm:table-cell">版本控制</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">对象数</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">容量</TableHead>
                    <TableHead className="hidden lg:table-cell">创建时间</TableHead>
                    <TableHead className="w-44 pr-2 text-right sm:w-auto sm:pr-4">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(buckets ?? []).map((b) => (
                    <TableRow key={b.name}>
                      <TableCell className="pl-4">
                        <Button type="button" variant="ghost" onClick={() => go(bucketHash(b.name))}
                          className="flex h-auto min-h-11 items-center justify-start gap-2.5 px-1 text-left font-medium whitespace-normal">
                          <HardDrive className="text-muted-foreground size-4.5 shrink-0" />
                          <span className="max-w-[30vw] truncate sm:max-w-xs">{b.name}</span>
                        </Button>
                        <span className="mt-1 flex flex-wrap items-center gap-1.5 sm:hidden">
                          <VersioningBadge status={b.versioning} />
                          {b.encryption && <Badge variant="secondary">已加密</Badge>}
                          <span className="text-muted-foreground text-sm tabular-nums">
                            {fmtNum(b.object_count)} 个对象 · {fmtSize(b.total_bytes)}
                            {b.owner ? ` · ${b.owner}` : ''}
                          </span>
                        </span>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">{b.owner ?? '—'}</TableCell>
                      <TableCell className="hidden sm:table-cell"><VersioningBadge status={b.versioning} /></TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">
                        {fmtNum(b.object_count)}
                        {b.quota_objects != null && (
                          <span className="text-muted-foreground block text-sm">/ {fmtNum(b.quota_objects)}</span>
                        )}
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">
                        {fmtSize(b.total_bytes)}
                        {b.quota_bytes != null && (
                          <span className="text-muted-foreground block text-sm">/ {fmtSize(b.quota_bytes)}</span>
                        )}
                        {b.encryption && <span className="mt-0.5 block"><Badge variant="secondary">已加密</Badge></span>}
                      </TableCell>
                      <TableCell className="text-muted-foreground hidden tabular-nums lg:table-cell">{fmtDate(b.created_at)}</TableCell>
                      <TableCell className="pr-4">
                        <div className="flex justify-end gap-0 sm:gap-1">
                          <Button variant="ghost" size="sm" className="hidden sm:inline-flex" onClick={() => go(bucketHash(b.name))}>打开</Button>
                          <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`整桶备份 ${b.name}`} onClick={() => bucketBackupZip(b.name).catch((e) => setErr((e as Error).message))}><Archive /></Button>} /><TooltipContent>整桶备份 zip</TooltipContent></Tooltip>
                          {isAdmin && (
                            <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`整桶迁移 ${b.name}`} onClick={() => setMigrating(b)}><ArrowRightLeft /></Button>} /><TooltipContent>整桶迁移到另一个桶</TooltipContent></Tooltip>
                          )}
                          <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`桶设置 ${b.name}`} onClick={() => go(bucketSettingsHash(b.name))}><Settings /></Button>} /><TooltipContent>桶设置</TooltipContent></Tooltip>
                          <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="text-destructive" aria-label={`删除桶 ${b.name}`} onClick={() => setDeleting(b)}><Trash2 /></Button>} /><TooltipContent>删除桶</TooltipContent></Tooltip>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}

      <Dialog open={createOpen} onOpenChange={(o) => !busy && setCreateOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建存储桶</DialogTitle>
            <DialogDescription className="text-[0.9375rem] leading-relaxed">
              3–63 个字符，只能用小写字母、数字、连字符和点，须以字母或数字开头结尾，不能是 IP 形式。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); create(); }} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="bucket-name" className="text-sm font-medium">桶名</Label>
              <Input id="bucket-name" value={name} autoFocus autoComplete="off" spellCheck={false}
                onChange={(e) => setName(e.target.value)} onBlur={() => setTouched(true)}
                placeholder="如：my-photos" aria-invalid={touched && !!nameErr} />
              {touched && nameErr && <ErrorText>{nameErr}</ErrorText>}
              {!nameErr && name.trim() && <p className="text-muted-foreground flex items-center gap-1.5 text-sm"><Check className="size-4" />名称格式可用（是否已被占用以服务端为准）</p>}
            </div>
            <div className="bg-muted/60 flex items-start gap-2 rounded-md border-l-2 border-l-foreground/70 px-3 py-2">
              <Info className="text-muted-foreground mt-0.5 size-4 shrink-0" />
              <p className="text-sm leading-relaxed">
                存储路径由系统自动管理，无需填写：对象文件存放在服务端绝对路径
                <code className="bg-muted mx-1 rounded px-1.5 py-0.5 font-mono text-xs">{storagePrefix}/{name.trim() || '<桶名>'}/</code>
                下，S3 访问路径为
                <code className="bg-muted mx-1 rounded px-1.5 py-0.5 font-mono text-xs">/{name.trim() || '<桶名>'}/&lt;对象key&gt;</code>
              </p>
            </div>
            {createErr && <ErrorText>{createErr}</ErrorText>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setCreateOpen(false)}>取消</Button>
              <Button type="submit" disabled={busy || !name.trim()}>
                {busy && <Spinner />}创建
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleting}
        title={`删除存储桶「${deleting?.name ?? ''}」？`}
        desc={<>
          只有空桶才能删除；桶内还有对象时服务端会拒绝。
          {deleting && deleting.object_count > 0 && <>当前桶内有 {fmtNum(deleting.object_count)} 个对象，请先清空再删除。</>}
          删除后不可恢复。
        </>}
        confirmLabel="删除桶"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          await api(bucketPath(deleting.name), { method: 'DELETE' });
          await load();
        }}
      />

      <MigrateDialog source={migrating} buckets={buckets ?? []}
        onClose={() => setMigrating(null)} onDone={load} />
    </div>
  );
}

const MIGRATE_STATUS_LABEL: Record<string, string> = {
  pending: '排队中', queued: '排队中', running: '迁移中', in_progress: '迁移中',
  completed: '已完成', done: '已完成', success: '已完成', succeeded: '已完成',
  failed: '失败', error: '失败', cancelled: '已取消',
};
const migrateTerminal = (status: string) =>
  ['completed', 'done', 'success', 'succeeded', 'failed', 'error', 'cancelled']
    .includes(status.toLowerCase());
const migrateErrorCount = (j: MigrateJob) =>
  Array.isArray(j.errors) ? j.errors.length : (j.errors ?? 0);

function MigrateJobLine({ job }: { job: MigrateJob }) {
  const pct = job.total > 0 ? Math.min(100, Math.floor((job.done / job.total) * 100)) : 0;
  const errs = migrateErrorCount(job);
  return (
    <div className="bg-card space-y-2 rounded-lg border px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2 text-[0.9375rem]">
        <span className="min-w-0 flex-1 truncate font-medium">
          {job.source} → {job.target}
        </span>
        <Badge variant={migrateTerminal(job.status) && errs === 0 ? 'secondary' : 'outline'}>
          {MIGRATE_STATUS_LABEL[job.status.toLowerCase()] ?? job.status}
        </Badge>
      </div>
      <Progress value={pct} />
      <p className="text-muted-foreground text-sm tabular-nums">
        {fmtNum(job.done)} / {fmtNum(job.total)} 个对象（{pct}%）
        {errs > 0 && <span className="text-destructive"> · {fmtNum(errs)} 个错误</span>}
        {' · 开始于 '}{fmtDate(job.created_at)}
        {job.finished_at ? <> · 结束于 {fmtDate(job.finished_at)}</> : null}
      </p>
      {Array.isArray(job.errors) && job.errors.length > 0 && (
        <p className="text-destructive text-sm leading-relaxed break-all">
          {job.errors.slice(0, 3).map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('；')}
          {job.errors.length > 3 ? ` …等 ${job.errors.length} 条` : ''}
        </p>
      )}
    </div>
  );
}

/** Whole-bucket migration (admin): pick existing target or a new bucket name. */
function MigrateDialog({ source, buckets, onClose, onDone }: {
  source: Bucket | null; buckets: Bucket[];
  onClose: () => void; onDone: () => void;
}) {
  const [target, setTarget] = React.useState('');
  const [newName, setNewName] = React.useState('');
  const [includeVersions, setIncludeVersions] = React.useState(false);
  const [job, setJob] = React.useState<MigrateJob | null>(null);
  const [jobs, setJobs] = React.useState<MigrateJob[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  React.useEffect(() => {
    if (!source) return;
    setTarget(''); setNewName(''); setIncludeVersions(false);
    setJob(null); setErr('');
    api<{ items: MigrateJob[] }>('/api/admin/migrate')
      .then((d) => setJobs((d.items ?? []).slice(0, 5)))
      .catch(() => setJobs([]));
  }, [source]);

  // Poll the running job until it reaches a terminal state.
  React.useEffect(() => {
    if (!job || migrateTerminal(job.status)) return;
    const t = window.setInterval(async () => {
      try {
        const fresh = await api<MigrateJob>(`/api/admin/migrate/${job.id}`);
        setJob(fresh);
        if (migrateTerminal(fresh.status)) onDone();
      } catch { /* keep polling; transient errors surface on next tick */ }
    }, 2000);
    return () => window.clearInterval(t);
  }, [job, onDone]);

  const finalTarget = newName.trim() || target;
  const targetErr = newName.trim()
    ? bucketNameError(newName.trim())
    : (!target ? '请选择目标桶，或填写新桶名' : '');
  const sameBucket = !!source && finalTarget === source.name;

  const start = async () => {
    if (!source || targetErr || sameBucket) return;
    setBusy(true); setErr('');
    try {
      const r = await api<{ job_id: number | string }>('/api/admin/migrate', {
        method: 'POST',
        body: { source: source.name, target: finalTarget, include_versions: includeVersions },
      });
      const fresh = await api<MigrateJob>(`/api/admin/migrate/${r.job_id}`)
        .catch(() => null);
      setJob(fresh ?? {
        id: r.job_id, source: source.name, target: finalTarget,
        status: 'running', total: 0, done: 0, errors: [],
        created_at: new Date().toISOString(),
      });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Dialog open={!!source} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>整桶迁移{source ? `「${source.name}」` : ''}</DialogTitle>
          <DialogDescription className="text-[0.9375rem] leading-relaxed">
            把源桶全部对象复制到目标桶（同名 key 覆盖），源桶数据保留不删。
            目标桶可从现有桶中选，也可填一个新桶名自动创建。迁移在后台执行，可关闭弹窗稍后回来查看。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <FormSelect id="migrate-target" label="目标桶（现有）" value={target}
            onChange={(v) => { setTarget(v); if (v) setNewName(''); }}
            options={[
              { value: '', label: '请选择目标桶' },
              ...buckets.filter((b) => b.name !== source?.name)
                .map((b) => ({ value: b.name, label: b.name })),
            ]} />
          <div className="space-y-2">
            <Label htmlFor="migrate-new-name" className="text-sm font-medium">
              或新建目标桶（填了优先于上方选择）
            </Label>
            <Input id="migrate-new-name" value={newName} autoComplete="off" spellCheck={false}
              placeholder="如：my-photos-copy"
              onChange={(e) => setNewName(e.target.value)} />
            {newName.trim() && targetErr && (
              <ErrorText>{targetErr}</ErrorText>
            )}
          </div>
          <Label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem] font-medium">
            <Switch checked={includeVersions} onCheckedChange={setIncludeVersions}
              aria-label="包含历史版本" />
            包含历史版本
            <span className="text-muted-foreground text-sm font-normal">
              关 = 只迁当前版本；开 = 连同旧版本与删除标记一起迁
            </span>
          </Label>
          {sameBucket && (
            <ErrorText>目标桶不能与源桶相同。</ErrorText>
          )}
          {err && <ErrorText>{err}</ErrorText>}
          {job && <MigrateJobLine job={job} />}
          {!job && jobs.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-medium">最近的迁移任务</p>
              {jobs.map((j) => <MigrateJobLine key={String(j.id)} job={j} />)}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {job && !migrateTerminal(job.status) ? '关闭（后台继续）' : '关闭'}
          </Button>
          <Button disabled={busy || !!targetErr || sameBucket
            || (!!job && !migrateTerminal(job.status))} onClick={start}>
            {busy && <Spinner />}
            <ArrowRightLeft />开始迁移
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- object browser ----------

function fileIcon(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const cls = 'text-muted-foreground size-5 shrink-0';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico'].includes(ext)) return <FileImage className={cls} />;
  if (['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(ext)) return <FileVideo className={cls} />;
  if (['mp3', 'wav', 'flac', 'ogg', 'm4a'].includes(ext)) return <FileAudio className={cls} />;
  if (['zip', 'tar', 'gz', 'bz2', 'xz', '7z', 'rar'].includes(ext)) return <FileArchive className={cls} />;
  if (['js', 'ts', 'tsx', 'jsx', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'sh', 'html', 'css'].includes(ext)) return <FileCode className={cls} />;
  if (['csv', 'xls', 'xlsx'].includes(ext)) return <FileSpreadsheet className={cls} />;
  if (['txt', 'md', 'log', 'json', 'xml', 'yml', 'yaml', 'toml', 'pdf', 'doc', 'docx'].includes(ext)) return <FileText className={cls} />;
  return <File className={cls} />;
}

interface UploadTask {
  id: number; name: string; key: string; size: number; pct: number;
  status: 'queued' | 'uploading' | 'done' | 'error'; error?: string;
}

type NameAction = { mode: 'rename' | 'copy'; obj: ObjectItem; value: string };

function copyTargetKey(key: string): string {
  const slash = key.lastIndexOf('/');
  const dir = slash >= 0 ? key.slice(0, slash + 1) : '';
  const base = slash >= 0 ? key.slice(slash + 1) : key;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? `${dir}${base.slice(0, dot)}-copy${base.slice(dot)}` : `${dir}${base}-copy`;
}

function BucketPage({ bucket, prefix }: { bucket: string; prefix: string }) {
  const [data, setData] = React.useState<ObjectList | null>(null);
  const [err, setErr] = React.useState('');
  const [notice, setNotice] = React.useState('');
  useNoticeToast(notice);
  const [loading, setLoading] = React.useState(true);
  const [searchInput, setSearchInput] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [drag, setDrag] = React.useState(false);
  const [tasks, setTasks] = React.useState<UploadTask[]>([]);
  const [folderOpen, setFolderOpen] = React.useState(false);
  const [folderName, setFolderName] = React.useState('');
  const [folderErr, setFolderErr] = React.useState('');
  const [nameAction, setNameAction] = React.useState<NameAction | null>(null);
  const [nameErr, setNameErr] = React.useState('');
  const [deleting, setDeleting] = React.useState<ObjectItem | null>(null);
  const [detailKey, setDetailKey] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<ObjectDetail | null>(null);
  const [detailErr, setDetailErr] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [versioning, setVersioning] = React.useState<VersioningStatus>('disabled');
  const [versionsKey, setVersionsKey] = React.useState<string | null>(null);
  const [folderDeleting, setFolderDeleting] = React.useState<{ name: string; prefix: string } | null>(null);
  const [folderRename, setFolderRename] = React.useState<{ from: string; value: string } | null>(null);
  const [folderRenameErr, setFolderRenameErr] = React.useState('');
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [batchDeleting, setBatchDeleting] = React.useState(false);
  const [previewKey, setPreviewKey] = React.useState<string | null>(null);
  const [presignKey, setPresignKey] = React.useState<string | null>(null);
  const [presignHours, setPresignHours] = React.useState('24');
  const [presignUrl, setPresignUrl] = React.useState('');
  const [presignErr, setPresignErr] = React.useState('');
  const [tagDraft, setTagDraft] = React.useState<{ k: string; v: string }[]>([]);
  const [tagErr, setTagErr] = React.useState('');
  const [resumeRecords, setResumeRecords] = React.useState<ResumeRecord[]>([]);
  const [resumePending, setResumePending] = React.useState<ResumeRecord | null>(null);
  const [resumeAbandon, setResumeAbandon] = React.useState<ResumeRecord | null>(null);
  const [folderOp, setFolderOp] = React.useState<{
    mode: 'move' | 'copy'; from: string; value: string; overwrite: boolean;
  } | null>(null);
  const [folderOpErr, setFolderOpErr] = React.useState('');
  const [acl, setAcl] = React.useState('');
  const [aclDraft, setAclDraft] = React.useState('private');
  const [aclErr, setAclErr] = React.useState('');
  const [restoreDays, setRestoreDays] = React.useState('7');
  const [selectSql, setSelectSql] = React.useState('SELECT * FROM s3object LIMIT 10');
  const [selectResult, setSelectResult] = React.useState<SelectResult | null>(null);
  const [selectErr, setSelectErr] = React.useState('');
  const [selectBusy, setSelectBusy] = React.useState(false);
  type DetailTab = 'detail' | 'preview' | 'edit' | 'image' | 'tags' | 'versions' | 'share';
  const [detailTab, setDetailTab] = React.useState<DetailTab>('detail');
  const [dragOverFolder, setDragOverFolder] = React.useState<string | null>(null);
  const [restoreOpen, setRestoreOpen] = React.useState(false);
  const [batchJobsOpen, setBatchJobsOpen] = React.useState(false);
  const [helpOpen, setHelpOpen] = React.useState(false);
  const [swipe, setSwipe] = React.useState<{ key: string; dx: number } | null>(null);
  const swipeStart = React.useRef<{ x: number; y: number; key: string; active: boolean } | null>(null);
  const searchWrapRef = React.useRef<HTMLDivElement>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const resumeFileRef = React.useRef<HTMLInputElement>(null);
  const taskId = React.useRef(0);
  const dragDepth = React.useRef(0);

  // Debounce search; searching is cross-directory (server-side, folders empty).
  React.useEffect(() => {
    const t = window.setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => window.clearTimeout(t);
  }, [searchInput]);
  React.useEffect(() => { setSearchInput(''); setSearch(''); setNotice(''); setSelected(new Set()); }, [bucket, prefix]);
  const refreshResume = React.useCallback(() => {
    setResumeRecords(listResumeUploads().filter((r) => r.bucket === bucket));
  }, [bucket]);
  React.useEffect(() => { refreshResume(); }, [refreshResume]);

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const params = new URLSearchParams();
      // Search is cross-directory per contract: don't scope it with prefix.
      if (search) params.set('search', search);
      else if (prefix) params.set('prefix', prefix);
      const qs = params.toString();
      setData(await api<ObjectList>(`${bucketPath(bucket)}/objects${qs ? `?${qs}` : ''}`));
    } catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  }, [bucket, prefix, search]);
  React.useEffect(() => { load(); }, [load ]);
  React.useEffect(() => {
    let alive = true;
    api<{ status: VersioningStatus }>(`${bucketPath(bucket)}/versioning`)
      .then((d) => { if (alive) setVersioning(d.status ?? 'disabled'); })
      .catch(() => { if (alive) setVersioning('disabled'); });
    return () => { alive = false; };
  }, [bucket]);

  const segments = prefix.split('/').filter(Boolean);
  const parentPrefix = segments.length > 1 ? `${segments.slice(0, -1).join('/')}/` : '';

  const handleFiles = React.useCallback((files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    const newTasks: UploadTask[] = list.map((f) => ({
      id: ++taskId.current, name: f.name, key: prefix + f.name, size: f.size,
      pct: 0, status: 'queued' as const,
    }));
    setTasks((t) => [...newTasks, ...t]);
    // Sequential queue: predictable progress, no multipart part storms.
    void (async () => {
      for (let i = 0; i < list.length; i += 1) {
        const file = list[i];
        const task = newTasks[i];
        setTasks((t) => t.map((x) => (x.id === task.id ? { ...x, status: 'uploading' as const } : x)));
        try {
          // eslint-disable-next-line no-await-in-loop
          await uploadObject(bucket, task.key, file, (pct) =>
            setTasks((t) => t.map((x) => (x.id === task.id ? { ...x, pct } : x))));
          setTasks((t) => t.map((x) => (x.id === task.id ? { ...x, pct: 100, status: 'done' as const } : x)));
        } catch (e) {
          setTasks((t) => t.map((x) => (x.id === task.id
            ? { ...x, status: 'error' as const, error: (e as Error).message } : x)));
        }
      }
      refreshResume();
      load();
    })();
  }, [bucket, prefix, load, refreshResume]);

  const continueResume = (rec: ResumeRecord, file: File) => {
    if (file.name !== rec.fileName || file.size !== rec.fileSize) {
      setErr(`所选文件与未完成上传不一致：需要「${rec.fileName}」（${fmtSize(rec.fileSize)}），`
        + `实际选了「${file.name}」（${fmtSize(file.size)}）。请选择原文件继续，或放弃该上传。`);
      return;
    }
    setErr('');
    const task: UploadTask = {
      id: ++taskId.current, name: file.name, key: rec.key, size: file.size,
      pct: 0, status: 'uploading',
    };
    setTasks((t) => [task, ...t]);
    void (async () => {
      try {
        await uploadObject(bucket, rec.key, file, (pct) =>
          setTasks((t) => t.map((x) => (x.id === task.id ? { ...x, pct } : x))),
        { resume: rec });
        setTasks((t) => t.map((x) => (x.id === task.id
          ? { ...x, pct: 100, status: 'done' as const } : x)));
        setNotice(`「${rec.key}」断点续传完成`);
      } catch (e) {
        setTasks((t) => t.map((x) => (x.id === task.id
          ? { ...x, status: 'error' as const, error: (e as Error).message } : x)));
      }
      refreshResume();
      load();
    })();
  };

  const submitFolderOp = async () => {
    if (!folderOp) return;
    const toRaw = folderOp.value.trim().replace(/^\/+/, '');
    if (!toRaw) { setFolderOpErr('目标前缀不能为空'); return; }
    const to = toRaw.endsWith('/') ? toRaw : `${toRaw}/`;
    if (to === folderOp.from) { setFolderOpErr('目标前缀与原前缀相同'); return; }
    if (folderOp.mode === 'move' && to.startsWith(folderOp.from)) {
      setFolderOpErr('不能把文件夹移动到它自己的子目录里');
      return;
    }
    setBusy(true); setFolderOpErr('');
    try {
      const r = await api<FolderOpResult>(
        `${bucketPath(bucket)}/folder/${folderOp.mode}`,
        { method: 'POST', body: { from: folderOp.from, to, overwrite: folderOp.overwrite } });
      const errCount = Array.isArray(r.errors) ? r.errors.length : 0;
      setNotice(`文件夹${folderOp.mode === 'move' ? '移动' : '复制'}完成：成功 ${fmtNum(r.done ?? 0)} 个`
        + `${r.skipped ? `，跳过 ${fmtNum(r.skipped)} 个（目标已存在）` : ''}`
        + `${errCount ? `，失败 ${fmtNum(errCount)} 个` : ''}`);
      setFolderOp(null);
      await load();
    } catch (e) { setFolderOpErr((e as Error).message); } finally { setBusy(false); }
  };

  const createFolder = async () => {
    const clean = folderName.trim().replace(/^\/+|\/+$/g, '');
    if (!clean) { setFolderErr('请输入目录名'); return; }
    if (clean.includes('//')) { setFolderErr('目录名不能包含连续的 /'); return; }
    setBusy(true); setFolderErr('');
    try {
      await api(`${bucketPath(bucket)}/folders`, {
        method: 'POST', body: { prefix: `${prefix}${clean}/` },
      });
      setFolderOpen(false); setFolderName('');
      setNotice(`目录「${clean}」已创建`);
      await load();
    } catch (e) { setFolderErr((e as Error).message); } finally { setBusy(false); }
  };

  const submitNameAction = async () => {
    if (!nameAction) return;
    const to = nameAction.value.trim().replace(/^\/+/, '');
    if (!to) { setNameErr('目标路径不能为空'); return; }
    if (to.endsWith('/')) { setNameErr('目标路径不能以 / 结尾（那是目录）'); return; }
    if (to === nameAction.obj.key) { setNameErr('目标路径与原路径相同'); return; }
    setBusy(true); setNameErr('');
    try {
      await api(`${bucketPath(bucket)}/${nameAction.mode === 'rename' ? 'move' : 'copy'}`, {
        method: 'POST', body: { from: nameAction.obj.key, to },
      });
      setNotice(nameAction.mode === 'rename' ? `已重命名为「${to}」` : `已复制为「${to}」`);
      setNameAction(null);
      await load();
    } catch (e) { setNameErr((e as Error).message); } finally { setBusy(false); }
  };

  const openDetail = async (obj: ObjectItem, tab: DetailTab = 'detail') => {
    setDetailKey(obj.key); setDetailTab(tab);
    setPresignKey(obj.key); setPresignUrl(''); setPresignErr('');
    setDetail(null); setDetailErr(''); setTagErr('');
    setAcl(''); setAclErr(''); setSelectResult(null); setSelectErr('');
    setSelectSql('SELECT * FROM s3object LIMIT 10');
    try {
      const d = await api<ObjectDetail>(
        `${bucketPath(bucket)}/object?key=${encodeURIComponent(obj.key)}`);
      setDetail(d);
      setTagDraft(Object.entries(d.tags ?? {}).map(([k, v]) => ({ k, v: String(v) })));
      if (d.acl) { setAcl(d.acl); setAclDraft(d.acl); }
    } catch (e) { setDetailErr((e as Error).message); }
    // ACL has its own endpoint; failure only disables that section.
    api<{ acl: string }>(`${bucketPath(bucket)}/acl?key=${encodeURIComponent(obj.key)}`)
      .then((r) => { if (r.acl) { setAcl(r.acl); setAclDraft(r.acl); } })
      .catch((e) => setAclErr(`ACL 加载失败：${(e as Error).message}`));
  };

  const reloadDetail = async () => {
    if (!detailKey) return;
    const d = await api<ObjectDetail>(
      `${bucketPath(bucket)}/object?key=${encodeURIComponent(detailKey)}`);
    setDetail(d);
  };

  const detailArchived = isArchivedClass(detail?.storage_class);
  const detailRestored = detail ? isRestored(detail) : false;
  const detailExt = (detailKey ?? '').split('.').pop()?.toLowerCase() ?? '';
  const detailSelectable = ['csv', 'json', 'jsonl', 'ndjson'].includes(detailExt)
    || /csv|json/.test(detail?.content_type ?? '');
  const detailIsImage = !!detailKey && isImageKey(detailKey, detail?.content_type);
  const detailIsText = !!detailKey && !detailIsImage
    && isTextKey(detailKey, detail?.content_type);

  const doDownload = async (obj: ObjectItem) => {
    setNotice('');
    if (isArchivedClass(obj.storage_class) && !isRestored(obj)) {
      setErr(`「${obj.key}」${ARCHIVED_HINT}`);
      return;
    }
    try { await downloadObject(bucket, obj.key); }
    catch (e) { setErr((e as Error).message); }
  };

  const toggleSelect = (key: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const doBatchDelete = async () => {
    const keys = [...selected];
    const r = await api<{ deleted: string[]; errors: { key: string; error: string }[] }>(
      `${bucketPath(bucket)}/batch-delete`, { method: 'POST', body: { keys } });
    setSelected(new Set());
    setNotice(`批量删除完成：成功 ${r.deleted.length} 个${r.errors.length ? `，失败 ${r.errors.length} 个（${r.errors[0].error}）` : ''}`);
    await load();
  };

  const doPresign = async () => {
    if (!presignKey) return;
    const hours = Number(presignHours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 168) {
      setPresignErr('有效期须为 1–168 小时');
      return;
    }
    setBusy(true); setPresignErr('');
    try {
      const r = await api<{ url: string }>(`${bucketPath(bucket)}/presign`, {
        method: 'POST', body: { key: presignKey, expires_secs: Math.round(hours * 3600) },
      });
      setPresignUrl(`${window.location.origin}${r.url}`);
    } catch (e) { setPresignErr((e as Error).message); } finally { setBusy(false); }
  };

  const saveTags = async () => {
    if (!detailKey) return;
    const tags: Record<string, string> = {};
    for (const t of tagDraft) {
      if (t.k.trim()) tags[t.k.trim()] = t.v;
    }
    setBusy(true); setTagErr('');
    try {
      await api(`${bucketPath(bucket)}/tags`, {
        method: 'PUT', body: { key: detailKey, tags },
      });
      setDetail((d) => (d ? { ...d, tags } : d));
      setNotice('标签已保存');
    } catch (e) { setTagErr((e as Error).message); } finally { setBusy(false); }
  };

  // Drag object row onto a folder row (HTML5 drag, desktop).
  const moveToFolder = async (key: string, folderPrefix: string) => {
    const base = key.split('/').filter(Boolean).pop() ?? key;
    const to = `${folderPrefix}${base}`;
    if (to === key) { setNotice(`「${key}」已在该目录中`); return; }
    setBusy(true); setErr('');
    try {
      await api(`${bucketPath(bucket)}/move`, { method: 'POST', body: { from: key, to } });
      setNotice(`已移动「${key}」到「${to}」`);
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const folderDropProps = (folderPrefix: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('application/x-os-object')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDragOverFolder(folderPrefix);
    },
    onDragLeave: () => setDragOverFolder((cur) => (cur === folderPrefix ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      const key = e.dataTransfer.getData('application/x-os-object');
      if (!key) return;
      e.preventDefault();
      e.stopPropagation();
      setDragOverFolder(null);
      void moveToFolder(key, folderPrefix);
    },
  });

  const contextItems = (o: ObjectItem): ObjectMenuItem[] => [
    { label: '详情', icon: <Info />, onClick: () => openDetail(o) },
    { label: '预览', icon: <Eye />, onClick: () => openDetail(o, 'preview') },
    ...(isTextKey(o.key, o.content_type)
      ? [{ label: '在线编辑', icon: <Pencil />, onClick: () => openDetail(o, 'edit') }]
      : []),
    ...(isImageKey(o.key, o.content_type)
      ? [{ label: '图片处理 / EXIF', icon: <FileImage />, onClick: () => openDetail(o, 'image') }]
      : []),
    { label: '下载', icon: <Download />, onClick: () => doDownload(o) },
    { label: '复制链接（预签名）', icon: <Link2 />, onClick: () => openDetail(o, 'share') },
    {
      label: '重命名 / 移动', icon: <Pencil />,
      onClick: () => { setNameErr(''); setNameAction({ mode: 'rename', obj: o, value: o.key }); },
    },
    {
      label: '复制', icon: <Copy />,
      onClick: () => { setNameErr(''); setNameAction({ mode: 'copy', obj: o, value: copyTargetKey(o.key) }); },
    },
    ...(versioning !== 'disabled'
      ? [{ label: '版本历史', icon: <History />, onClick: () => setVersionsKey(o.key) }]
      : []),
    { label: '删除', icon: <Trash2 />, danger: true, onClick: () => setDeleting(o) },
  ];

  // Mobile swipe-left on object rows reveals a delete button.
  const swipeProps = (o: ObjectItem) => ({
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0];
      swipeStart.current = { x: t.clientX, y: t.clientY, key: o.key, active: false };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const start = swipeStart.current;
      if (!start || start.key !== o.key) return;
      const t = e.touches[0];
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (!start.active) {
        if (Math.abs(dy) > Math.abs(dx) || dx > -12) return;
        start.active = true;
      }
      setSwipe({ key: o.key, dx: Math.max(-88, Math.min(0, dx)) });
    },
    onTouchEnd: () => {
      const start = swipeStart.current;
      swipeStart.current = null;
      if (!start?.active) return;
      setSwipe((cur) => (cur && cur.key === o.key && cur.dx < -44
        ? { key: o.key, dx: -88 }
        : null));
    },
  });

  // Keyboard shortcuts (bucket page only; ignored while typing / dialog open).
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[data-slot="dialog-content"], [data-slot="sheet-content"]')) return;
      if (e.key === '/') {
        e.preventDefault();
        searchWrapRef.current?.querySelector('input')?.focus();
      } else if (e.key === 'u' || e.key === 'U') {
        fileRef.current?.click();
      } else if (e.key === 'r' || e.key === 'R') {
        load();
      } else if (e.key === 'Delete' && selected.size > 0) {
        setBatchDeleting(true);
      } else if (e.key === '?') {
        setHelpOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [load, selected]);

  const folders = data?.folders ?? [];
  // Hide zero-byte folder placeholder objects (key ends with '/').
  const objects = (data?.objects ?? []).filter((o) => !(o.key.endsWith('/') && o.size === 0));
  const isEmpty = !loading && folders.length === 0 && objects.length === 0;

  return (
    <div className="space-y-4">
      {/* Breadcrumb */}
      <div className="flex flex-wrap items-center gap-1">
        <Breadcrumb aria-label="目录路径">
          <BreadcrumbList className="text-[0.9375rem]">
            <BreadcrumbItem>
              <BreadcrumbLink href="#/buckets" className="flex min-h-11 items-center px-1 font-medium"
                onClick={(e) => { e.preventDefault(); go('#/buckets'); }}>存储桶</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              {segments.length === 0
                ? <BreadcrumbPage className="flex min-h-11 max-w-[50vw] items-center truncate px-1 font-semibold">{bucket}</BreadcrumbPage>
                : (
                  <BreadcrumbLink href={bucketHash(bucket)} className="flex min-h-11 max-w-[50vw] items-center truncate px-1 font-medium"
                    onClick={(e) => { e.preventDefault(); go(bucketHash(bucket)); }}>{bucket}</BreadcrumbLink>
                )}
            </BreadcrumbItem>
            {segments.map((seg, i) => (
              <React.Fragment key={`${seg}-${i}`}>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  {i === segments.length - 1
                    ? <BreadcrumbPage className="flex min-h-11 max-w-[40vw] items-center truncate px-1 font-semibold">{seg}</BreadcrumbPage>
                    : (
                      <BreadcrumbLink href={bucketHash(bucket, `${segments.slice(0, i + 1).join('/')}/`)}
                        className="flex min-h-11 max-w-[40vw] items-center truncate px-1 font-medium"
                        onClick={(e) => { e.preventDefault(); go(bucketHash(bucket, `${segments.slice(0, i + 1).join('/')}/`)); }}>
                        {seg}
                      </BreadcrumbLink>
                    )}
                </BreadcrumbItem>
              </React.Fragment>
            ))}
          </BreadcrumbList>
        </Breadcrumb>
        {loading && <Spinner className="text-muted-foreground ml-1 size-4" />}
      </div>

      {/* Toolbar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div ref={searchWrapRef} className="w-full sm:max-w-xs sm:flex-1">
          <InputGroup className="h-11 sm:h-9">
            <InputGroupAddon><Search /></InputGroupAddon>
            <InputGroupInput placeholder="跨目录搜索对象 key…" value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)} aria-label="搜索对象" />
          </InputGroup>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {prefix && !search && (
            <Button variant="outline" onClick={() => go(bucketHash(bucket, parentPrefix))}>
              <ArrowUp />上一级
            </Button>
          )}
          <Button variant="outline" onClick={load} disabled={loading} aria-label="刷新列表">
            <RefreshCw className={loading ? 'animate-spin' : ''} /><span className="hidden sm:inline">刷新</span>
          </Button>
          <Button variant="outline"
            onClick={() => go(`#/search?bucket=${encodeURIComponent(bucket)}`)}>
            <ScanSearch />高级搜索
          </Button>
          <Button variant="outline" onClick={() => { setFolderErr(''); setFolderOpen(true); }}>
            <FolderPlus />新建目录
          </Button>
          <Button variant="outline" onClick={() => setRestoreOpen(true)}>
            <ArchiveRestore />从 zip 还原
          </Button>
          <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="键盘快捷键帮助"
            onClick={() => setHelpOpen(true)}><Keyboard /></Button>} /><TooltipContent>键盘快捷键（?）</TooltipContent></Tooltip>
          <Button onClick={() => fileRef.current?.click()}><Upload />上传文件</Button>
          <Input ref={fileRef} type="file" multiple className="hidden" aria-label="选择要上传的文件"
            onChange={(e) => { if (e.target.files) handleFiles(e.target.files); e.target.value = ''; }} />
        </div>
      </div>
      {search && (
        <p className="text-muted-foreground text-sm leading-relaxed">
          当前为跨目录搜索「{search}」的结果，清空搜索框回到目录视图。
        </p>
      )}
      {err && <ErrorBanner message={err} onRetry={load} />}
      {resumeRecords.length > 0 && (
        <div className="space-y-2">
          {resumeRecords.map((rec) => (
            <div key={rec.upload_id} role="status"
              className="bg-card flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3">
              <Upload className="text-muted-foreground size-5 shrink-0" />
              <p className="min-w-0 flex-1 text-[0.9375rem] leading-relaxed">
                未完成的分片上传：<span className="font-mono break-all">{rec.key}</span>
                <span className="text-muted-foreground">
                  （{rec.fileName} · {fmtSize(rec.fileSize)} · 上次 {fmtDate(rec.updatedAt)}）
                </span>
                <span className="text-muted-foreground block text-sm">
                  选择同一个原文件即可断点续传，已上传的分片会自动跳过。
                </span>
              </p>
              <span className="flex shrink-0 gap-2">
                <Button size="sm" onClick={() => {
                  setResumePending(rec);
                  resumeFileRef.current?.click();
                }}>选择原文件继续</Button>
                <Button variant="outline" size="sm" className="text-destructive"
                  onClick={() => setResumeAbandon(rec)}>放弃</Button>
              </span>
            </div>
          ))}
          <Input ref={resumeFileRef} type="file" className="hidden"
            aria-label="选择原文件继续上传"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f && resumePending) continueResume(resumePending, f);
              e.target.value = '';
            }} />
        </div>
      )}
      {selected.size > 0 && (
        <div className="bg-card flex flex-wrap items-center gap-2 rounded-lg border px-3.5 py-2.5">
          <p className="text-[0.9375rem] font-medium">已选 {selected.size} 个对象</p>
          <span className="flex-1" />
          <Button variant="outline" size="sm" disabled={busy}
            onClick={async () => {
              setBusy(true);
              try { await batchDownloadZip(bucket, [...selected]); }
              catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
            }}>
            <Archive />打包下载 zip
          </Button>
          <Button variant="outline" size="sm" disabled={busy}
            onClick={() => setBatchJobsOpen(true)}>
            <ListChecks />批量操作
          </Button>
          <Button variant="outline" size="sm" className="text-destructive" disabled={busy}
            onClick={() => setBatchDeleting(true)}>
            <Trash2 />批量删除
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>取消选择</Button>
        </div>
      )}

      {/* Upload tasks: floating panel */}
      {tasks.length > 0 && (
        <div role="status" aria-label="上传进度"
          className="bg-card fixed right-3 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-50 flex max-h-[60dvh] w-[min(22rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-lg border shadow-[var(--shadow-pop)] sm:right-5 lg:bottom-5">
          <div className="flex items-center gap-2 border-b px-4 py-2.5">
            <Upload className="size-4 shrink-0" />
            <p className="min-w-0 flex-1 truncate text-sm font-semibold">
              上传{tasks.some((t) => t.status === 'uploading' || t.status === 'queued')
                ? `中 ${tasks.filter((t) => t.status === 'done').length}/${tasks.length}`
                : '完成'}
            </p>
            {tasks.every((t) => t.status === 'done' || t.status === 'error') && (
              <Button variant="ghost" size="sm" onClick={() => setTasks([])}>清除</Button>
            )}
            <Button variant="ghost" size="icon" aria-label="关闭上传面板"
              onClick={() => setTasks((x) => x.filter((y) => y.status === 'uploading' || y.status === 'queued'))}>
              <X />
            </Button>
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
            {tasks.map((t) => (
              <div key={t.id} className="flex items-center gap-3 rounded-md border px-3 py-2.5">
                {t.status === 'done'
                  ? <span className="os-check-pop bg-primary text-primary-foreground flex size-6 shrink-0 items-center justify-center rounded-full"><Check className="size-4" /></span>
                  : t.status === 'error'
                    ? <TriangleAlert className="text-destructive size-5 shrink-0" />
                    : <Spinner className="text-muted-foreground size-5 shrink-0" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[0.9375rem] font-medium" title={t.key}>
                    {t.name}
                    {t.size > MULTIPART_THRESHOLD && <Badge variant="secondary" className="ml-2">分片上传</Badge>}
                  </p>
                  {(t.status === 'uploading' || t.status === 'queued') && (
                    <>
                      <Progress value={t.pct} className="mt-2" />
                      <p className="text-muted-foreground mt-1 text-sm tabular-nums">
                        {t.status === 'queued' ? '排队中' : `上传中 ${t.pct}%`} · {fmtSize(t.size)}
                      </p>
                    </>
                  )}
                  {t.status === 'done' && <p className="text-muted-foreground text-sm tabular-nums">{fmtSize(t.size)} · 上传成功</p>}
                  {t.status === 'error' && <p className="text-destructive text-sm">{t.error}</p>}
                </div>
                {(t.status === 'done' || t.status === 'error') && (
                  <Button variant="ghost" size="icon" aria-label="移除这条上传记录"
                    onClick={() => setTasks((x) => x.filter((y) => y.id !== t.id))}><X /></Button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* List with drag-drop target */}
      <div
        className="relative"
        onDragEnter={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault(); dragDepth.current += 1; setDrag(true);
        }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
        onDragLeave={() => { dragDepth.current -= 1; if (dragDepth.current <= 0) { dragDepth.current = 0; setDrag(false); } }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault(); dragDepth.current = 0; setDrag(false);
          handleFiles(e.dataTransfer.files);
        }}
      >
        {drag && (
          <div className="bg-accent/80 pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-foreground/50 text-center">
            <Upload className="size-8" strokeWidth={1.5} />
            <p className="font-semibold">松开鼠标，上传到当前目录</p>
          </div>
        )}
        {loading && !data
          ? <SkeletonRows rows={5} />
          : isEmpty
            ? <EmptyState
                icon={search ? <Search /> : <Folder />}
                title={search ? '没有匹配的对象' : '此目录为空'}
                desc={search
                  ? `没有 key 包含「${search}」的对象，换个关键词试试。`
                  : '拖拽文件到这里，或点「上传文件」添加第一个对象；也可以先新建目录。'}
                action={!search && <Button onClick={() => fileRef.current?.click()}><Upload />上传文件</Button>}
              />
            : (
              <Card className="gap-0 overflow-hidden py-0">
                <Table className="max-sm:table-fixed">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-11 pl-4">
                        <Checkbox aria-label="全选本页对象" className="size-5 align-middle"
                          checked={objects.length > 0 && objects.every((o) => selected.has(o.key))}
                          onCheckedChange={(checked) => setSelected(checked
                            ? new Set(objects.map((o) => o.key)) : new Set())} />
                      </TableHead>
                      <TableHead>名称</TableHead>
                      <TableHead className="hidden w-24 text-right sm:table-cell">大小</TableHead>
                      <TableHead className="hidden w-44 lg:table-cell">修改时间</TableHead>
                      <TableHead className="w-14 pr-4 text-right sm:w-32">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {folders.map((f) => (
                      <TableRow key={f.prefix} {...folderDropProps(f.prefix)}
                        className={cn(dragOverFolder === f.prefix
                          && 'bg-accent outline-2 -outline-offset-2 outline-foreground/40')}>
                        <TableCell className="pl-4" />
                        <TableCell>
                          <Button type="button" variant="ghost" onClick={() => go(bucketHash(bucket, f.prefix))}
                            className="flex h-auto min-h-11 items-center justify-start gap-2.5 px-1 text-left font-medium whitespace-normal">
                            <Folder className="size-5 shrink-0" />
                            <span className="max-w-[45vw] truncate sm:max-w-md">{f.name.replace(/\/$/, '')}</span>
                          </Button>
                        </TableCell>
                        <TableCell className="text-muted-foreground hidden text-right sm:table-cell">—</TableCell>
                        <TableCell className="text-muted-foreground hidden lg:table-cell">—</TableCell>
                        <TableCell className="pr-4">
                          <div className="flex items-center justify-end gap-1">
                            <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="max-sm:hidden" aria-label={`重命名文件夹 ${f.prefix}`}
                              onClick={() => {
                                setFolderRenameErr('');
                                setFolderRename({ from: f.prefix, value: f.name.replace(/\/$/, '') });
                              }}><Pencil /></Button>} /><TooltipContent>重命名文件夹</TooltipContent></Tooltip>
                            <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="text-destructive max-sm:hidden"
                              aria-label={`删除文件夹 ${f.prefix}`}
                              onClick={() => setFolderDeleting(f)}><Trash2 /></Button>} /><TooltipContent>删除文件夹（递归）</TooltipContent></Tooltip>
                            <DropdownMenu>
                              <DropdownMenuTrigger render={<Button variant="ghost" size="icon" />}
                                aria-label={`更多文件夹操作 ${f.prefix}`}>
                                <Ellipsis className="size-5" />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent>
                                <DropdownMenuItem onClick={() => go(bucketHash(bucket, f.prefix))}>
                                  <Folder />打开
                                </DropdownMenuItem>
                                <DropdownMenuItem disabled={busy} onClick={async () => {
                                  setBusy(true); setErr('');
                                  try {
                                    await folderDownloadZip(bucket, f.prefix);
                                    setNotice(`文件夹「${f.prefix}」已打包下载`);
                                  } catch (e) { setErr((e as Error).message); }
                                  finally { setBusy(false); }
                                }}><FolderDown />打包下载 zip</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => {
                                  setFolderOpErr('');
                                  setFolderOp({ mode: 'move', from: f.prefix, value: f.prefix, overwrite: false });
                                }}><FolderInput />移动到…</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => {
                                  setFolderOpErr('');
                                  setFolderOp({
                                    mode: 'copy', from: f.prefix,
                                    value: `${f.prefix.replace(/\/$/, '')}-copy/`, overwrite: false,
                                  });
                                }}><Copy />复制到…</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => {
                                  setFolderRenameErr('');
                                  setFolderRename({ from: f.prefix, value: f.name.replace(/\/$/, '') });
                                }}><Pencil />重命名</DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem className="text-destructive"
                                  onClick={() => setFolderDeleting(f)}>
                                  <Trash2 />递归删除
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                            <ChevronRight className="text-muted-foreground size-4 shrink-0 max-sm:hidden" />
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                    {objects.map((o) => (
                      <ContextMenu key={o.key}>
                        <ContextMenuTrigger render={(
                          <TableRow
                            draggable
                            onDragStart={(e) => {
                              e.dataTransfer.setData('application/x-os-object', o.key);
                              e.dataTransfer.effectAllowed = 'move';
                            }}
                            onDragEnd={() => setDragOverFolder(null)}
                            {...swipeProps(o)}
                            className={cn('touch-pan-y',
                              swipe?.key === o.key && 'bg-card relative z-[1]')}
                            style={swipe?.key === o.key
                              ? { transform: `translateX(${swipe.dx}px)` }
                              : undefined} />
                        )}>
                        <TableCell className="pl-4">
                          <Checkbox aria-label={`选择 ${o.key}`}
                            className="size-5 align-middle"
                            checked={selected.has(o.key)}
                            onCheckedChange={() => toggleSelect(o.key)} />
                        </TableCell>
                        <TableCell>
                          <Button type="button" variant="ghost" onClick={() => openDetail(o)}
                            className="flex h-auto min-h-11 items-center justify-start gap-2.5 px-1 text-left whitespace-normal">
                            {isImageKey(o.key, o.content_type)
                              ? <ObjectThumb bucket={bucket} objectKey={o.key} />
                              : fileIcon(o.name || o.key)}
                            <span className="min-w-0">
                              <span className="block max-w-[45vw] truncate font-medium sm:max-w-md">
                                {search ? o.key : (o.name || o.key)}
                              </span>
                              {search && o.key.includes('/') && (
                                <span className="text-muted-foreground block max-w-[45vw] truncate text-sm sm:max-w-md">
                                  {o.key.slice(0, o.key.lastIndexOf('/') + 1)}
                                </span>
                              )}
                              <span className="text-muted-foreground block max-w-[45vw] truncate text-sm tabular-nums sm:hidden">
                                {fmtSize(o.size)} · {fmtDate(o.last_modified)}
                              </span>
                              {isArchivedClass(o.storage_class) && (
                                <span className="mt-1 flex">
                                  <StorageClassBadge sc={o.storage_class} restored={isRestored(o)} />
                                </span>
                              )}
                            </span>
                          </Button>
                        </TableCell>
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">{fmtSize(o.size)}</TableCell>
                        <TableCell className="text-muted-foreground hidden tabular-nums lg:table-cell">{fmtDate(o.last_modified)}</TableCell>
                        <TableCell className="relative pr-4">
                          {swipe?.key === o.key && swipe.dx < 0 && (
                            <Button type="button" variant="destructive" aria-label={`删除 ${o.key}`}
                              onClick={() => { setSwipe(null); setDeleting(o); }}
                              style={{ width: -swipe.dx, transform: `translateX(${-swipe.dx}px)` }}
                              className="absolute top-0 right-0 z-10 flex h-full flex-col items-center justify-center gap-0.5 overflow-hidden rounded-none text-sm font-medium whitespace-nowrap">
                              <Trash2 className="size-5 shrink-0" />删除
                            </Button>
                          )}
                          <div className="flex items-center justify-end gap-1">
                            {versioning !== 'disabled' && (
                              <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="max-sm:hidden" aria-label={`查看版本 ${o.key}`}
                                onClick={() => setVersionsKey(o.key)}><History /></Button>} /><TooltipContent>版本历史</TooltipContent></Tooltip>
                            )}
                            <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="max-sm:hidden" aria-label={`下载 ${o.key}`}
                              onClick={() => doDownload(o)}><Download /></Button>} /><TooltipContent>下载</TooltipContent></Tooltip>
                            <DropdownMenu>
                              <DropdownMenuTrigger render={<Button variant="ghost" size="icon" />} aria-label={`更多操作 ${o.key}`}>
                                <Ellipsis className="size-5" />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent>
                                <DropdownMenuItem onClick={() => openDetail(o, 'preview')}><Eye />预览</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => openDetail(o)}><Info />详情</DropdownMenuItem>
                                {isTextKey(o.key, o.content_type) && (
                                  <DropdownMenuItem onClick={() => openDetail(o, 'edit')}>
                                    <Pencil />在线编辑
                                  </DropdownMenuItem>
                                )}
                                {isImageKey(o.key, o.content_type) && (
                                  <DropdownMenuItem onClick={() => openDetail(o, 'image')}>
                                    <FileImage />图片处理 / EXIF
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuItem onClick={() => openDetail(o, 'share')}>
                                  <Link2 />预签名链接
                                </DropdownMenuItem>
                                {versioning !== 'disabled' && (
                                  <DropdownMenuItem onClick={() => setVersionsKey(o.key)}><History />版本历史</DropdownMenuItem>
                                )}
                                <DropdownMenuItem onClick={() => doDownload(o)}><Download />下载</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => { setNameErr(''); setNameAction({ mode: 'rename', obj: o, value: o.key }); }}>
                                  <Pencil />重命名 / 移动
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => { setNameErr(''); setNameAction({ mode: 'copy', obj: o, value: copyTargetKey(o.key) }); }}>
                                  <Copy />复制
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem className="text-destructive" onClick={() => setDeleting(o)}>
                                  <Trash2 />删除
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </TableCell>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="min-w-52" aria-label="对象操作菜单">
                          {contextItems(o).map((item) => (
                            <ContextMenuItem key={item.label}
                              variant={item.danger ? 'destructive' : 'default'}
                              onClick={item.onClick}>
                              {item.icon}{item.label}
                            </ContextMenuItem>
                          ))}
                        </ContextMenuContent>
                      </ContextMenu>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            )}
      </div>
      {!isEmpty && data && (
        <p className="text-muted-foreground text-sm tabular-nums">
          {folders.length} 个目录 · {objects.length} 个对象
          {objects.length > 0 && <> · 本页合计 {fmtSize(objects.reduce((s, o) => s + o.size, 0))}</>}
        </p>
      )}

      {/* New folder */}
      <Dialog open={folderOpen} onOpenChange={(o) => !busy && setFolderOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建目录</DialogTitle>
            <DialogDescription className="text-[0.9375rem] leading-relaxed">
              在当前目录{prefix ? <> <span className="font-mono">{prefix}</span></> : '（桶根目录）'}下创建，
              可用 / 建嵌套目录，如 <span className="font-mono">a/b</span>。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); createFolder(); }} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="folder-name" className="text-sm font-medium">目录名</Label>
              <Input id="folder-name" value={folderName} autoFocus autoComplete="off"
                onChange={(e) => setFolderName(e.target.value)} placeholder="如：photos/2026" />
            </div>
            {folderErr && <ErrorText>{folderErr}</ErrorText>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setFolderOpen(false)}>取消</Button>
              <Button type="submit" disabled={busy || !folderName.trim()}>
                {busy && <Spinner />}创建目录
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Rename / copy */}
      <Dialog open={!!nameAction} onOpenChange={(o) => !o && !busy && setNameAction(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{nameAction?.mode === 'rename' ? '重命名 / 移动对象' : '复制对象'}</DialogTitle>
            <DialogDescription className="text-[0.9375rem] leading-relaxed break-all">
              原路径：<span className="font-mono">{nameAction?.obj.key}</span>
              {nameAction?.mode === 'rename' && '。改目录部分即移动到其他目录，目标目录不存在也会自动形成。'}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); submitNameAction(); }} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="target-key" className="text-sm font-medium">目标路径（完整 key）</Label>
              <Input id="target-key" value={nameAction?.value ?? ''} autoFocus autoComplete="off" spellCheck={false}
                onChange={(e) => setNameAction((a) => (a ? { ...a, value: e.target.value } : a))} />
            </div>
            {nameErr && <ErrorText>{nameErr}</ErrorText>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setNameAction(null)}>取消</Button>
              <Button type="submit" disabled={busy || !nameAction?.value.trim()}>
                {busy && <Spinner />}
                {nameAction?.mode === 'rename' ? '重命名' : '复制'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Detail: unified right drawer with tabs */}
      <Sheet open={!!detailKey} onOpenChange={(o) => !o && setDetailKey(null)}>
        <SheetContent className="data-[side=right]:sm:max-w-xl">
          <SheetHeader>
            <SheetTitle className="pr-8 break-all">{detailKey}</SheetTitle>
            <SheetDescription>对象详情</SheetDescription>
          </SheetHeader>
          <Tabs value={detailTab}
            onValueChange={(v) => setDetailTab(String(v) as DetailTab)}
            className="min-h-0 flex-1">
            <TabsList aria-label="对象详情分类" className="w-full shrink-0 justify-start">
              <TabsTrigger value="detail"><Info />详情</TabsTrigger>
              <TabsTrigger value="preview"><Eye />预览</TabsTrigger>
              {detailIsText && <TabsTrigger value="edit"><Pencil />编辑</TabsTrigger>}
              {detailIsImage && <TabsTrigger value="image"><FileImage />图片</TabsTrigger>}
              <TabsTrigger value="tags"><Tags />标签与权限</TabsTrigger>
              <TabsTrigger value="versions"><History />版本</TabsTrigger>
              <TabsTrigger value="share"><Link2 />分享</TabsTrigger>
            </TabsList>
            <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
              <TabsContent value="detail" className="space-y-4 pt-2">
                {detailErr && <ErrorText>{detailErr}</ErrorText>}
                {!detail && !detailErr && (
                  <p className="text-muted-foreground flex items-center gap-2 text-sm">
                    <Spinner className="size-4" />加载详情…
                  </p>
                )}
                {detail && (
                  <dl className="space-y-2.5 text-[0.9375rem]">
                    {[
                      ['大小', `${fmtSize(detail.size)}（${fmtNum(detail.size)} B）`],
                      ['类型', detail.content_type || '—'],
                      ['修改时间', fmtDate(detail.last_modified)],
                    ].map(([k, v]) => (
                      <div key={k} className="flex gap-3">
                        <dt className="text-muted-foreground w-20 shrink-0">{k}</dt>
                        <dd className="min-w-0 flex-1 break-all tabular-nums">{v}</dd>
                      </div>
                    ))}
                    <div className="flex items-start gap-3">
                      <dt className="text-muted-foreground w-20 shrink-0 pt-1.5">ETag</dt>
                      <dd className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 font-mono text-sm break-all">{detail.etag || '—'}</span>
                        {detail.etag && <CopyBtn text={detail.etag} />}
                      </dd>
                    </div>
                    {(detail.encrypted || detail.legal_hold || detail.retain_until) && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {detail.encrypted && <Badge variant="secondary">SSE 已加密</Badge>}
                        {detail.legal_hold && <Badge variant="destructive">法律保全中</Badge>}
                        {detail.retain_until && (
                          <Badge variant="outline">保留至 {fmtDate(detail.retain_until)}</Badge>
                        )}
                      </div>
                    )}
                    {detail.metadata && Object.keys(detail.metadata).length > 0 && (
                      <div className="flex gap-3">
                        <dt className="text-muted-foreground w-20 shrink-0">元数据</dt>
                        <dd className="min-w-0 flex-1 space-y-1">
                          {Object.entries(detail.metadata).map(([k, v]) => (
                            <p key={k} className="font-mono text-sm break-all">{k}: {String(v)}</p>
                          ))}
                        </dd>
                      </div>
                    )}
                  </dl>
                )}
                {detailKey && <ReplicationStatusLine bucket={bucket} objectKey={detailKey} />}
                {detail && (
                  <div className="space-y-2.5 pt-1"><Separator />
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <Snowflake className="size-4" />存储类型
                      <StorageClassBadge sc={detail.storage_class} restored={detailRestored} always />
                      {detail.storage_class && (
                        <span className="text-muted-foreground font-mono text-sm">{detail.storage_class}</span>
                      )}
                    </p>
                    {detailArchived && !detailRestored && (
                      <p className="text-muted-foreground text-sm leading-relaxed">
                        归档对象不能直接下载/预览，需先解冻（生成临时副本），解冻有效期内可正常下载。
                      </p>
                    )}
                    {detailArchived && detailRestored && (
                      <p className="text-muted-foreground text-sm leading-relaxed">
                        已解冻，可正常下载
                        {(detail.restored_until ?? detail.restore_expires_at)
                          ? <>，有效期至 {fmtDate(detail.restored_until ?? detail.restore_expires_at)}</>
                          : null}。
                      </p>
                    )}
                    <div className="flex flex-wrap items-end gap-2">
                      {!detailArchived && (
                        <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
                          if (!detailKey) return;
                          setBusy(true); setDetailErr('');
                          try {
                            await api(`${bucketPath(bucket)}/storage-class`, {
                              method: 'PUT', body: { key: detailKey, storage_class: 'GLACIER' },
                            });
                            await reloadDetail(); await load();
                            setNotice(`「${detailKey}」已转入归档存储`);
                          } catch (e) { setDetailErr((e as Error).message); }
                          finally { setBusy(false); }
                        }}><Snowflake />转归档</Button>
                      )}
                      {detailArchived && (
                        <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
                          if (!detailKey) return;
                          setBusy(true); setDetailErr('');
                          try {
                            await api(`${bucketPath(bucket)}/storage-class`, {
                              method: 'PUT', body: { key: detailKey, storage_class: 'STANDARD' },
                            });
                            await reloadDetail(); await load();
                            setNotice(`「${detailKey}」已转回标准存储`);
                          } catch (e) { setDetailErr((e as Error).message); }
                          finally { setBusy(false); }
                        }}><Archive />转标准</Button>
                      )}
                      {detailArchived && !detailRestored && (
                        <>
                          <div className="space-y-1.5">
                            <Label htmlFor="restore-days" className="text-sm font-medium">解冻有效期（天）</Label>
                            <Input id="restore-days" type="number" min={1} max={365} value={restoreDays}
                              className="w-28" onChange={(e) => setRestoreDays(e.target.value)} />
                          </div>
                          <Button size="sm" disabled={busy} onClick={async () => {
                            if (!detailKey) return;
                            const days = Number.parseInt(restoreDays, 10);
                            if (!Number.isInteger(days) || days < 1 || days > 365) {
                              setDetailErr('解冻有效期须为 1–365 天');
                              return;
                            }
                            setBusy(true); setDetailErr('');
                            try {
                              await api(`${bucketPath(bucket)}/restore`, {
                                method: 'POST', body: { key: detailKey, days },
                              });
                              await reloadDetail(); await load();
                              setNotice(`「${detailKey}」已解冻，有效期 ${days} 天`);
                            } catch (e) { setDetailErr((e as Error).message); }
                            finally { setBusy(false); }
                          }}><Flame />解冻</Button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="preview" className="pt-2">
                {detailTab === 'preview' && detailKey && (
                  <InlinePreview bucket={bucket} objectKey={detailKey} />
                )}
              </TabsContent>

              {detailIsText && (
                <TabsContent value="edit" className="pt-2">
                  {detailTab === 'edit' && detailKey && (
                    <TextEditor bucket={bucket} objectKey={detailKey}
                      onSaved={async () => { await reloadDetail(); await load(); }} />
                  )}
                </TabsContent>
              )}

              {detailIsImage && (
                <TabsContent value="image" className="pt-2">
                  {detailTab === 'image' && detailKey && (
                    <ImageTools bucket={bucket} objectKey={detailKey} onDone={load} />
                  )}
                </TabsContent>
              )}

              <TabsContent value="tags" className="space-y-5 pt-2">
                {detail && (
                  <div className="space-y-2">
                    <p className="flex items-center gap-1.5 text-sm font-medium"><Tags className="size-4" />标签</p>
                    {tagDraft.map((t, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <Input aria-label="标签键" placeholder="键" value={t.k} className="flex-1"
                          onChange={(e) => setTagDraft((x) => x.map((y, j) => (j === i ? { ...y, k: e.target.value } : y)))} />
                        <Input aria-label="标签值" placeholder="值" value={t.v} className="flex-1"
                          onChange={(e) => setTagDraft((x) => x.map((y, j) => (j === i ? { ...y, v: e.target.value } : y)))} />
                        <Button variant="ghost" size="icon" aria-label="删除标签"
                          onClick={() => setTagDraft((x) => x.filter((_, j) => j !== i))}><Trash2 /></Button>
                      </div>
                    ))}
                    {tagErr && <ErrorText>{tagErr}</ErrorText>}
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" disabled={tagDraft.length >= 10}
                        onClick={() => setTagDraft((x) => [...x, { k: '', v: '' }])}>
                        <Plus />添加标签
                      </Button>
                      <Button size="sm" disabled={busy} onClick={saveTags}>
                        {busy && <Spinner />}保存标签
                      </Button>
                    </div>
                  </div>
                )}
                {detail && (
                  <div className="space-y-2.5 pt-1"><Separator />
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <Lock className="size-4" />对象 ACL
                      {acl && <Badge variant={acl === 'private' ? 'outline' : 'secondary'}>{acl}</Badge>}
                    </p>
                    <FormSelect id="object-acl" label="访问权限" value={aclDraft}
                      onChange={setAclDraft}
                      options={[
                        { value: 'private', label: '私有（仅所有者与管理员）' },
                        { value: 'public-read', label: '公开读（任何人可下载）' },
                        { value: 'public-read-write', label: '公开读写（任何人可下载与覆盖）' },
                        ...(!['private', 'public-read', 'public-read-write'].includes(aclDraft)
                          ? [{ value: aclDraft, label: `当前值：${aclDraft}` }] : []),
                      ]}
                      hint={aclDraft === 'private'
                        ? '私有：只有桶所有者、管理员与持有密钥者可访问。'
                        : '公开意味着任何人无需登录、知道 key 即可访问该对象，公开读写还允许他人覆盖内容，请谨慎。'} />
                    {aclErr && <ErrorText>{aclErr}</ErrorText>}
                    <Button size="sm" disabled={busy || aclDraft === acl || (!acl && !!aclErr)}
                      onClick={async () => {
                      if (!detailKey) return;
                      setBusy(true); setAclErr('');
                      try {
                        await api(`${bucketPath(bucket)}/acl?key=${encodeURIComponent(detailKey)}`, {
                          method: 'PUT', body: { acl: aclDraft },
                        });
                        setAcl(aclDraft);
                        setNotice(`「${detailKey}」ACL 已更新为 ${aclDraft}`);
                      } catch (e) { setAclErr((e as Error).message); }
                      finally { setBusy(false); }
                    }}>
                      {busy && <Spinner />}保存 ACL
                    </Button>
                  </div>
                )}
                {detail && (
                  <div className="space-y-2 pt-1"><Separator />
                    <p className="flex items-center gap-1.5 text-sm font-medium">
                      <ShieldCheck className="size-4" />对象锁
                    </p>
                    {detail.legal_hold || detail.retain_until
                      ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {detail.legal_hold && <Badge variant="destructive">法律保全中，禁止删除/覆盖</Badge>}
                          {detail.retain_until && (
                            <Badge variant="outline">保留至 {fmtDate(detail.retain_until)}，保留期内禁止删除/覆盖</Badge>
                          )}
                        </div>
                      )
                      : (
                        <p className="text-muted-foreground text-sm leading-relaxed">
                          该对象未被对象锁锁定。默认保留天数在桶设置「高级 → 对象锁与加密」中配置，
                          对新写入对象生效。
                        </p>
                      )}
                  </div>
                )}
                {detail && detailSelectable && (
                  <div className="space-y-2.5 pt-1"><Separator />
                    <p className="flex items-center gap-1.5 text-sm font-medium">
                      <TableIcon className="size-4" />S3 Select 试查
                    </p>
                    <p className="text-muted-foreground text-sm leading-relaxed">
                      对 CSV / JSON 对象跑 SQL，只返回匹配的行，不必整文件下载。表名固定为 s3object。
                    </p>
                    <div className="space-y-2">
                      <Label htmlFor="select-sql" className="text-sm font-medium">SQL</Label>
                      <Textarea id="select-sql" value={selectSql} spellCheck={false}
                        onChange={(e) => setSelectSql(e.target.value)}
                        className="min-h-20 font-mono text-base leading-relaxed sm:text-sm" />
                    </div>
                    {selectErr && <ErrorText>{selectErr}</ErrorText>}
                    <Button size="sm" disabled={selectBusy || !selectSql.trim()} onClick={async () => {
                      if (!detailKey) return;
                      setSelectBusy(true); setSelectErr(''); setSelectResult(null);
                      try {
                        setSelectResult(await api<SelectResult>(`${bucketPath(bucket)}/select`, {
                          method: 'POST', body: { key: detailKey, sql: selectSql.trim() },
                        }));
                      } catch (e) { setSelectErr((e as Error).message); }
                      finally { setSelectBusy(false); }
                    }}>
                      {selectBusy ? <Spinner /> : <Play />}执行查询
                    </Button>
                    {selectResult && (
                      <div className="space-y-2">
                        <p className="text-muted-foreground text-sm tabular-nums">
                          返回 {fmtNum(selectResult.row_count ?? selectResult.rows.length)} 行
                          {selectResult.truncated ? '（结果已截断，请加 LIMIT 或缩小条件）' : ''}
                        </p>
                        <div className="max-h-72 overflow-auto rounded-md border">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                {(selectResult.columns ?? []).map((c, i) => (
                                  <TableHead key={i} className="whitespace-nowrap">{c}</TableHead>
                                ))}
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {(selectResult.rows ?? []).map((row, ri) => (
                                <TableRow key={ri}>
                                  {(Array.isArray(row) ? row : [row]).map((cell, ci) => (
                                    <TableCell key={ci} className="max-w-64 truncate text-sm whitespace-nowrap"
                                      title={cell == null ? '' : String(cell)}>
                                      {cell == null ? '—' : String(cell)}
                                    </TableCell>
                                  ))}
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </TabsContent>

              <TabsContent value="versions" className="space-y-3 pt-2">
                <p className="text-muted-foreground text-[0.9375rem] leading-relaxed">
                  {versioning === 'disabled'
                    ? '本桶未启用版本控制，覆盖与删除不保留历史版本。可在桶设置中启用版本控制。'
                    : '查看该对象的全部历史版本，可下载、恢复为当前版本或彻底删除单个版本。'}
                </p>
                <Button variant="outline" disabled={!detailKey}
                  onClick={() => detailKey && setVersionsKey(detailKey)}>
                  <History />打开版本历史
                </Button>
              </TabsContent>

              <TabsContent value="share" className="space-y-3 pt-2">
                <p className="text-muted-foreground text-[0.9375rem] leading-relaxed break-all">
                  为 <span className="font-mono">{detailKey}</span> 生成免登录下载链接（预签名），
                  有效期内任何人可打开。
                </p>
                <div className="space-y-2">
                  <Label htmlFor="presign-hours" className="text-sm font-medium">有效期（小时，1–168）</Label>
                  <Input id="presign-hours" type="number" min={1} max={168} value={presignHours}
                    className="max-w-40" onChange={(e) => setPresignHours(e.target.value)} />
                </div>
                {presignUrl && (
                  <div className="space-y-2">
                    <Label htmlFor="presign-url" className="text-sm font-medium">链接</Label>
                    <div className="flex items-center gap-2">
                      <Input id="presign-url" readOnly value={presignUrl} className="flex-1 font-mono text-sm"
                        onFocus={(e) => e.target.select()} />
                      <CopyBtn text={presignUrl} label="复制链接" />
                    </div>
                  </div>
                )}
                {presignErr && <ErrorText>{presignErr}</ErrorText>}
                <Button disabled={busy} onClick={doPresign}>
                  {busy && <Spinner />}生成链接
                </Button>
              </TabsContent>
            </div>
          </Tabs>
          <SheetFooter>
            <Button variant="outline" onClick={() => setDetailKey(null)}>关闭</Button>
            <Button disabled={!detailKey} onClick={() => {
              if (detailArchived && !detailRestored) {
                setDetailTab('detail');
                setDetailErr(ARCHIVED_HINT);
                return;
              }
              const obj = objects.find((o) => o.key === detailKey);
              if (obj) doDownload(obj);
              else if (detailKey) downloadObject(bucket, detailKey).catch((e) => setErr((e as Error).message));
            }}><Download />下载</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={!!deleting}
        title="删除对象？"
        desc={<>将永久删除 <span className="font-mono break-all">{deleting?.key}</span>
          {deleting && <>（{fmtSize(deleting.size)}）</>}，删除后不可恢复。</>}
        confirmLabel="删除对象"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          await api(`${bucketPath(bucket)}/object?key=${encodeURIComponent(deleting.key)}`, { method: 'DELETE' });
          setNotice(`已删除「${deleting.key}」`);
          await load();
        }}
      />

      {/* Folder rename: new name is the last segment; parent prefix kept. */}
      <Dialog open={!!folderRename} onOpenChange={(o) => !o && !busy && setFolderRename(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名文件夹</DialogTitle>
            <DialogDescription className="text-[0.9375rem] leading-relaxed break-all">
              原路径：<span className="font-mono">{folderRename?.from}</span>。
              文件夹下全部对象会一并移动到新名称下。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={async (e) => {
            e.preventDefault();
            if (!folderRename) return;
            const clean = folderRename.value.trim().replace(/^\/+|\/+$/g, '');
            if (!clean) { setFolderRenameErr('请输入新名称'); return; }
            if (clean.includes('//')) { setFolderRenameErr('名称不能包含连续的 /'); return; }
            const parent = folderRename.from.slice(0, folderRename.from.length
              - folderRename.from.replace(/\/$/, '').split('/').pop()!.length - 1);
            const to = `${parent}${clean}/`;
            if (to === folderRename.from) { setFolderRenameErr('新名称与原名称相同'); return; }
            setBusy(true); setFolderRenameErr('');
            try {
              const r = await api<{ moved: number }>(`${bucketPath(bucket)}/folder/rename`, {
                method: 'POST', body: { from: folderRename.from, to },
              });
              setNotice(`文件夹已重命名为「${clean}」，共移动 ${fmtNum(r.moved ?? 0)} 个对象`);
              setFolderRename(null);
              await load();
            } catch (ex) { setFolderRenameErr((ex as Error).message); } finally { setBusy(false); }
          }} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="folder-new-name" className="text-sm font-medium">新名称</Label>
              <Input id="folder-new-name" value={folderRename?.value ?? ''} autoFocus autoComplete="off"
                onChange={(e) => setFolderRename((a) => (a ? { ...a, value: e.target.value } : a))} />
            </div>
            {folderRenameErr && <ErrorText>{folderRenameErr}</ErrorText>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setFolderRename(null)}>取消</Button>
              <Button type="submit" disabled={busy || !folderRename?.value.trim()}>
                {busy && <Spinner />}重命名
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!folderDeleting}
        title={`删除文件夹「${folderDeleting?.name.replace(/\/$/, '') ?? ''}」？`}
        desc={<>
          将<strong>递归删除</strong> <span className="font-mono break-all">{folderDeleting?.prefix}</span>
          之下的全部对象（含子目录），此操作不可撤销。
          {versioning === 'enabled' && '本桶已启用版本控制：删除会为每个对象产生删除标记，历史版本仍可在版本历史中恢复。'}
          {versioning === 'suspended' && '本桶版本控制已暂停：删除语义与单对象删除一致。'}
        </>}
        confirmLabel="递归删除文件夹"
        onClose={() => setFolderDeleting(null)}
        onConfirm={async () => {
          if (!folderDeleting) return;
          const r = await api<{ deleted: number }>(
            `${bucketPath(bucket)}/folder?prefix=${encodeURIComponent(folderDeleting.prefix)}`,
            { method: 'DELETE' });
          setNotice(`文件夹已删除，共删除 ${fmtNum(r.deleted ?? 0)} 个对象`);
          await load();
        }}
      />

      <ConfirmDialog
        open={batchDeleting}
        title={`批量删除 ${selected.size} 个对象？`}
        desc={<>将删除选中的 {selected.size} 个对象；锁定中的对象会被跳过并报告失败。删除后不可恢复
          {versioning === 'enabled' ? '（版本控制已启用：产生删除标记，历史版本可恢复）' : ''}。</>}
        confirmLabel="批量删除"
        onClose={() => setBatchDeleting(false)}
        onConfirm={async () => { await doBatchDelete(); }}
      />

      <PreviewDialog bucket={bucket} objectKey={previewKey} onClose={() => setPreviewKey(null)} />

      <Dialog open={!!folderOp} onOpenChange={(o) => !o && !busy && setFolderOp(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{folderOp?.mode === 'move' ? '移动文件夹' : '复制文件夹'}</DialogTitle>
            <DialogDescription className="text-[0.9375rem] leading-relaxed break-all">
              原前缀：<span className="font-mono">{folderOp?.from}</span>。
              文件夹下全部对象（含子目录）会{folderOp?.mode === 'move' ? '移动' : '复制'}到目标前缀下，
              相对路径保持不变。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); submitFolderOp(); }} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="folder-op-target" className="text-sm font-medium">目标前缀</Label>
              <Input id="folder-op-target" value={folderOp?.value ?? ''} autoFocus autoComplete="off"
                spellCheck={false} placeholder="如：archive/2026/"
                onChange={(e) => setFolderOp((a) => (a ? { ...a, value: e.target.value } : a))} />
              <p className="text-muted-foreground text-sm leading-relaxed">
                以 / 结尾的前缀；不写结尾的 / 会自动补上。目标目录不存在也会自动形成。
              </p>
            </div>
            <Label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem] font-medium">
              <Switch checked={!!folderOp?.overwrite}
                onCheckedChange={(c) => setFolderOp((a) => (a ? { ...a, overwrite: c } : a))}
                aria-label="覆盖目标已存在的对象" />
              覆盖目标已存在的对象
              <span className="text-muted-foreground text-sm font-normal">关 = 跳过并计数</span>
            </Label>
            {folderOpErr && <ErrorText>{folderOpErr}</ErrorText>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy}
                onClick={() => setFolderOp(null)}>取消</Button>
              <Button type="submit" disabled={busy || !folderOp?.value.trim()}>
                {busy && <Spinner />}
                {folderOp?.mode === 'move' ? '移动' : '复制'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!resumeAbandon}
        title="放弃这个未完成的上传？"
        desc={<>
          将中止 <span className="font-mono break-all">{resumeAbandon?.key}</span>
          （{resumeAbandon?.fileName} · {resumeAbandon ? fmtSize(resumeAbandon.fileSize) : ''}）
          的分片上传并删除服务端已上传的分片，之后只能从头上传。
        </>}
        confirmLabel="放弃上传"
        onClose={() => setResumeAbandon(null)}
        onConfirm={async () => {
          if (!resumeAbandon) return;
          await abandonResumeUpload(resumeAbandon);
          refreshResume();
          setNotice(`已放弃「${resumeAbandon.key}」的未完成上传`);
        }}
      />

      <VersionsDialog bucket={bucket} objectKey={versionsKey}
        onClose={() => setVersionsKey(null)}
        onChanged={async (msg) => { setNotice(msg); await load(); }} />

      <RestoreZipDialog bucket={bucket} open={restoreOpen}
        onClose={() => setRestoreOpen(false)}
        onDone={async (msg) => { setNotice(msg); await load(); }} />
      <BatchJobsDialog bucket={bucket} keys={[...selected]} open={batchJobsOpen}
        onClose={() => setBatchJobsOpen(false)}
        onCreated={(msg) => setNotice(msg)} />
      <ShortcutHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}

// ---------- object preview ----------

function PreviewDialog({ bucket, objectKey, onClose }: {
  bucket: string; objectKey: string | null; onClose: () => void;
}) {
  const [url, setUrl] = React.useState('');
  const [text, setText] = React.useState('');
  const [kind, setKind] = React.useState<'image' | 'pdf' | 'video' | 'audio' | 'text' | 'other'>('other');
  const [err, setErr] = React.useState('');
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    if (!objectKey) return;
    let alive = true;
    let objectUrl = '';
    setLoading(true); setErr(''); setText(''); setUrl('');
    previewBlob(bucket, objectKey)
      .then(async (blob) => {
        if (!alive) return;
        const type = blob.type || '';
        const ext = objectKey.split('.').pop()?.toLowerCase() ?? '';
        if (type.startsWith('image/')) setKind('image');
        else if (type === 'application/pdf' || ext === 'pdf') setKind('pdf');
        else if (type.startsWith('video/')) setKind('video');
        else if (type.startsWith('audio/')) setKind('audio');
        else if (type.startsWith('text/') || ['json', 'xml', 'md', 'log', 'csv', 'yml', 'yaml', 'toml'].includes(ext)) {
          setKind('text');
          const raw = await blob.slice(0, 512 * 1024).text();
          if (alive) setText(raw + (blob.size > 512 * 1024 ? '\n…（仅显示前 512 KB）' : ''));
          return;
        } else setKind('other');
        objectUrl = URL.createObjectURL(blob);
        if (alive) setUrl(objectUrl);
      })
      .catch((e) => { if (alive) setErr((e as Error).message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [bucket, objectKey]);

  return (
    <Dialog open={!!objectKey} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="pr-8 break-all">{objectKey}</DialogTitle>
          <DialogDescription>对象预览</DialogDescription>
        </DialogHeader>
        {loading && (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <Spinner className="size-4" />加载预览…
          </p>
        )}
        {err && <ErrorText>{err}</ErrorText>}
        {!loading && !err && kind === 'image' && url && (
          <img src={url} alt={objectKey ?? ''} className="max-h-[65dvh] w-full rounded-md object-contain" />
        )}
        {!loading && !err && kind === 'pdf' && url && (
          <iframe src={url} title="PDF 预览" className="h-[65dvh] w-full rounded-md border" />
        )}
        {!loading && !err && kind === 'video' && url && (
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <video src={url} controls className="max-h-[65dvh] w-full rounded-md" />
        )}
        {!loading && !err && kind === 'audio' && url && (
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <audio src={url} controls className="w-full" />
        )}
        {!loading && !err && kind === 'text' && (
          <ScrollArea className="bg-muted/60 max-h-[65dvh] rounded-md border">
            <pre className="px-3.5 py-3 font-mono text-sm leading-relaxed whitespace-pre-wrap break-all">{text}</pre>
          </ScrollArea>
        )}
        {!loading && !err && kind === 'other' && (
          <p className="text-muted-foreground text-[0.9375rem] leading-relaxed">
            该类型不支持在线预览，请下载后查看。
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>关闭</Button>
          <Button disabled={!objectKey} onClick={() => {
            if (objectKey) downloadObject(bucket, objectKey).catch((e) => setErr((e as Error).message));
          }}><Download />下载</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- object versions ----------

function VersionsDialog({ bucket, objectKey, onClose, onChanged }: {
  bucket: string; objectKey: string | null;
  onClose: () => void; onChanged: (msg: string) => Promise<void>;
}) {
  const [versions, setVersions] = React.useState<ObjectVersion[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(0);
  const PAGE_SIZE = 10;
  const [err, setErr] = React.useState('');
  const [busyId, setBusyId] = React.useState('');
  const [deleting, setDeleting] = React.useState<ObjectVersion | null>(null);

  const load = React.useCallback(async (p = page) => {
    if (!objectKey) return;
    setErr(''); setVersions(null);
    try {
      const d = await api<{ items: ObjectVersion[]; total: number }>(
        `${bucketPath(bucket)}/versions?key=${encodeURIComponent(objectKey)}`
        + `&limit=${PAGE_SIZE}&offset=${p * PAGE_SIZE}`);
      setVersions(d.items); setTotal(d.total);
    } catch (e) { setErr((e as Error).message); }
  }, [bucket, objectKey, page]);
  React.useEffect(() => { setPage(0); }, [objectKey]);
  React.useEffect(() => { if (objectKey) load(page); }, [objectKey, page]); // eslint-disable-line react-hooks/exhaustive-deps
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const act = async (v: ObjectVersion, fn: () => Promise<void>) => {
    setBusyId(v.version_id); setErr('');
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusyId(''); }
  };

  return (
    <>
      <Sheet open={!!objectKey} onOpenChange={(o) => !o && onClose()}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle className="pr-8 break-all">版本历史</SheetTitle>
            <SheetDescription className="text-[0.9375rem] leading-relaxed break-all">
              <span className="font-mono">{objectKey}</span> 的全部版本，最新在前。
              恢复会把该版本内容写为当前版本；彻底删除只删这一个版本，不可恢复。
            </SheetDescription>
          </SheetHeader>
          {err && <ErrorText>{err}</ErrorText>}
          {!versions && !err && (
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <Spinner className="size-4" />加载版本…
            </p>
          )}
          {versions && versions.length === 0 && (
            <p className="text-muted-foreground text-[0.9375rem]">暂无版本记录。</p>
          )}
          {versions && versions.length > 0 && (
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
              {versions.map((v) => (
                <div key={v.version_id} className="bg-card rounded-lg border px-3.5 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium" title={v.version_id}>
                      {v.version_id.length > 18 ? `${v.version_id.slice(0, 18)}…` : v.version_id}
                    </span>
                    <CopyBtn text={v.version_id} label="复制 ID" />
                    {v.is_latest && <Badge>最新</Badge>}
                    {v.is_delete_marker && <Badge variant="destructive">删除标记</Badge>}
                  </div>
                  <p className="text-muted-foreground mt-1.5 text-sm tabular-nums">
                    {v.is_delete_marker ? '删除标记（无内容）' : fmtSize(v.size)}
                    {' · '}{fmtDate(v.last_modified)}
                    {v.etag && <> · ETag <span className="font-mono break-all">{v.etag}</span></>}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {!v.is_delete_marker && (
                      <Button variant="outline" size="sm" disabled={busyId === v.version_id}
                        onClick={() => act(v, async () => {
                          if (objectKey) await downloadObject(bucket, objectKey, v.version_id);
                        })}>
                        <Download />下载该版本
                      </Button>
                    )}
                    {!v.is_latest && !v.is_delete_marker && (
                      <Button variant="outline" size="sm" disabled={busyId === v.version_id}
                        onClick={() => act(v, async () => {
                          await api(`${bucketPath(bucket)}/versions/restore`, {
                            method: 'POST', body: { key: objectKey, version_id: v.version_id },
                          });
                          await load();
                          await onChanged(`已恢复「${objectKey}」的版本 ${v.version_id.slice(0, 18)} 为当前版本`);
                        })}>
                        {busyId === v.version_id
                          ? <Spinner /> : <RotateCcw />}
                        恢复为当前
                      </Button>
                    )}
                    <Button variant="outline" size="sm" className="text-destructive"
                      disabled={busyId === v.version_id} onClick={() => setDeleting(v)}>
                      <Trash2 />彻底删除该版本
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {total > PAGE_SIZE && (
            <div className="flex items-center justify-between gap-2">
              <p className="text-muted-foreground text-sm tabular-nums">
                共 {total} 个版本 · 第 {page + 1}/{pageCount} 页
              </p>
              <div className="flex gap-1.5">
                <Button variant="outline" size="sm" disabled={page <= 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}>上一页</Button>
                <Button variant="outline" size="sm" disabled={page >= pageCount - 1}
                  onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}>下一页</Button>
              </div>
            </div>
          )}
          <SheetFooter>
            <Button variant="outline" onClick={() => load()}><RefreshCw />刷新</Button>
            <Button onClick={onClose}>关闭</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={!!deleting}
        title="彻底删除这个版本？"
        desc={<>
          将永久删除 <span className="font-mono break-all">{objectKey}</span> 的版本
          {' '}<span className="font-mono break-all">{deleting?.version_id}</span>
          {deleting?.is_latest && '（这是最新版本，删除后上一版本将成为当前版本）'}
          {deleting?.is_delete_marker && '（这是删除标记，删除后被它遮住的版本将重新可见）'}
          ，不可恢复。
        </>}
        confirmLabel="彻底删除"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting || !objectKey) return;
          await api(`${bucketPath(bucket)}/versions?key=${encodeURIComponent(objectKey)}`
            + `&version_id=${encodeURIComponent(deleting.version_id)}`, { method: 'DELETE' });
          await load();
          await onChanged(`已彻底删除「${objectKey}」的一个版本`);
        }}
      />
    </>
  );
}

// ---------- advanced search ----------

const PAGE_SIZE = 50;

function tagsText(tags: SearchItem['tags']): string {
  if (!tags) return '';
  if (Array.isArray(tags)) return tags.map((t) => `${t.key}=${t.value}`).join(' · ');
  return Object.entries(tags).map(([k, v]) => `${k}=${v}`).join(' · ');
}

interface SearchFilters {
  bucket: string; q: string; tagKey: string; tagValue: string;
  minMb: string; maxMb: string; from: string; to: string; ext: string;
}

function SearchPage({ initialBucket }: { initialBucket: string }) {
  const buckets = useBucketOptions();
  const [draft, setDraft] = React.useState<SearchFilters>({
    bucket: initialBucket, q: '', tagKey: '', tagValue: '',
    minMb: '', maxMb: '', from: '', to: '', ext: '',
  });
  const [applied, setApplied] = React.useState<SearchFilters>(draft);
  const [items, setItems] = React.useState<SearchItem[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(0);
  const [err, setErr] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [preview, setPreview] = React.useState<{ bucket: string; key: string } | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const q = new URLSearchParams({
        limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE),
      });
      if (applied.bucket) q.set('bucket', applied.bucket);
      if (applied.q.trim()) q.set('q', applied.q.trim());
      if (applied.tagKey.trim()) q.set('tag_key', applied.tagKey.trim());
      if (applied.tagValue.trim()) q.set('tag_value', applied.tagValue.trim());
      const min = Number(applied.minMb);
      if (applied.minMb.trim() && Number.isFinite(min)) {
        q.set('min_size', String(Math.round(min * 1024 * 1024)));
      }
      const max = Number(applied.maxMb);
      if (applied.maxMb.trim() && Number.isFinite(max)) {
        q.set('max_size', String(Math.round(max * 1024 * 1024)));
      }
      if (applied.from) q.set('from', applied.from);
      if (applied.to) q.set('to', applied.to);
      const ext = applied.ext.trim().replace(/^\./, '');
      if (ext) q.set('ext', ext);
      const r = await api<{ items: SearchItem[]; total: number }>(`/api/search?${q}`);
      setItems(r.items ?? []); setTotal(r.total ?? 0);
    } catch (e) { setErr((e as Error).message); setItems([]); }
    finally { setLoading(false); }
  }, [applied, page]);
  React.useEffect(() => { load(); }, [load]);

  const submit = () => {
    const min = Number(draft.minMb); const max = Number(draft.maxMb);
    if (draft.minMb.trim() && draft.maxMb.trim()
      && Number.isFinite(min) && Number.isFinite(max) && min > max) {
      setErr('最小大小不能大于最大大小');
      return;
    }
    if (draft.from && draft.to && draft.from > draft.to) {
      setErr('开始日期不能晚于结束日期');
      return;
    }
    setErr(''); setPage(0); setApplied(draft);
  };
  const reset = () => {
    const empty: SearchFilters = {
      bucket: '', q: '', tagKey: '', tagValue: '',
      minMb: '', maxMb: '', from: '', to: '', ext: '',
    };
    setDraft(empty); setPage(0); setApplied(empty);
  };
  const set = (patch: Partial<SearchFilters>) => setDraft((d) => ({ ...d, ...patch }));

  const doDownload = async (it: SearchItem) => {
    if (isArchivedClass(it.storage_class) && !isRestored(it)) {
      setErr(`「${it.key}」${ARCHIVED_HINT}`);
      return;
    }
    try { await downloadObject(it.bucket, it.key); }
    catch (e) { setErr((e as Error).message); }
  };

  return (
    <div className="space-y-4">
      <PageHead title="高级搜索"
        desc="跨桶按 key 关键词、标签、大小、修改日期与扩展名筛选对象，结果可直接预览、下载或跳到所在目录。" />
      <Card>
        <CardContent className="space-y-3 pt-1">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="search-bucket" className="text-sm font-medium">存储桶</Label>
              <BucketFilterSelect id="search-bucket" value={draft.bucket} buckets={buckets}
                onChange={(v) => set({ bucket: v })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="search-q" className="text-sm font-medium">key 关键词</Label>
              <Input id="search-q" value={draft.q} autoComplete="off" spellCheck={false}
                placeholder="如：invoice 或 photos/2026"
                onChange={(e) => set({ q: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="search-ext" className="text-sm font-medium">扩展名</Label>
              <Input id="search-ext" value={draft.ext} autoComplete="off" spellCheck={false}
                placeholder="如：pdf / jpg / csv（可不带点）"
                onChange={(e) => set({ ext: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="search-tag-key" className="text-sm font-medium">标签键</Label>
              <Input id="search-tag-key" value={draft.tagKey} autoComplete="off" spellCheck={false}
                placeholder="如：env" onChange={(e) => set({ tagKey: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="search-tag-value" className="text-sm font-medium">标签值</Label>
              <Input id="search-tag-value" value={draft.tagValue} autoComplete="off" spellCheck={false}
                placeholder="如：prod（与标签键同时匹配）"
                onChange={(e) => set({ tagValue: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-2">
                <Label htmlFor="search-min" className="text-sm font-medium">最小（MB）</Label>
                <Input id="search-min" type="number" min={0} step="any" value={draft.minMb}
                  placeholder="不限" onChange={(e) => set({ minMb: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="search-max" className="text-sm font-medium">最大（MB）</Label>
                <Input id="search-max" type="number" min={0} step="any" value={draft.maxMb}
                  placeholder="不限" onChange={(e) => set({ maxMb: e.target.value })} />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="search-from" className="text-sm font-medium">修改日期起</Label>
              <Input id="search-from" type="date" value={draft.from}
                onChange={(e) => set({ from: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="search-to" className="text-sm font-medium">修改日期止</Label>
              <Input id="search-to" type="date" value={draft.to}
                onChange={(e) => set({ to: e.target.value })} />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={submit} disabled={loading}>
              {loading ? <Spinner /> : <Search />}搜索
            </Button>
            <Button variant="outline" onClick={reset} disabled={loading}>清空条件</Button>
          </div>
        </CardContent>
      </Card>

      {err && <ErrorBanner message={err} onRetry={load} />}
      {items === null || (loading && items.length === 0)
        ? <SkeletonRows rows={5} />
        : items.length === 0 && !err
          ? <EmptyState icon={<ScanSearch />} title="没有匹配的对象"
              desc="换个关键词或放宽筛选条件再试；标签条件需要对象确实打了该标签。" />
          : items.length > 0 && (
            <>
              <p className="text-muted-foreground text-sm tabular-nums">
                共 {fmtNum(total)} 个匹配对象
              </p>
              <Card className="gap-0 overflow-hidden py-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="pl-4">对象</TableHead>
                      <TableHead className="hidden md:table-cell">桶</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">大小</TableHead>
                      <TableHead className="hidden lg:table-cell">修改时间</TableHead>
                      <TableHead className="pr-4 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((it) => (
                      <TableRow key={`${it.bucket}/${it.key}`}>
                        <TableCell className="pl-4">
                          <Button type="button" variant="ghost"
                            onClick={() => go(bucketHash(it.bucket,
                              it.key.includes('/') ? it.key.slice(0, it.key.lastIndexOf('/') + 1) : ''))}
                            className="flex h-auto min-h-11 items-center justify-start gap-2.5 px-1 text-left whitespace-normal">
                            {fileIcon(it.key)}
                            <span className="min-w-0">
                              <span className="block max-w-[45vw] truncate font-medium sm:max-w-md"
                                title={it.key}>{it.key}</span>
                              <span className="text-muted-foreground block max-w-[45vw] truncate text-sm md:hidden">
                                {it.bucket} · {fmtSize(it.size)} · {fmtDate(it.last_modified)}
                              </span>
                              {tagsText(it.tags) && (
                                <span className="text-muted-foreground block max-w-[52vw] truncate text-sm sm:max-w-md">
                                  <Tags className="mr-1 inline size-3.5" />{tagsText(it.tags)}
                                </span>
                              )}
                              {isArchivedClass(it.storage_class) && (
                                <span className="mt-1 flex">
                                  <StorageClassBadge sc={it.storage_class} restored={isRestored(it)} />
                                </span>
                              )}
                            </span>
                          </Button>
                        </TableCell>
                        <TableCell className="hidden max-w-44 truncate md:table-cell">{it.bucket}</TableCell>
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">{fmtSize(it.size)}</TableCell>
                        <TableCell className="text-muted-foreground hidden tabular-nums lg:table-cell">
                          {fmtDate(it.last_modified)}
                        </TableCell>
                        <TableCell className="pr-4">
                          <div className="flex items-center justify-end gap-1">
                            <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`预览 ${it.key}`} onClick={() => setPreview({ bucket: it.bucket, key: it.key })}>
                              <Eye />
                            </Button>} /><TooltipContent>预览</TooltipContent></Tooltip>
                            <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`下载 ${it.key}`} onClick={() => doDownload(it)}><Download /></Button>} /><TooltipContent>下载</TooltipContent></Tooltip>
                            <Button variant="ghost" size="sm" className="hidden sm:inline-flex"
                              onClick={() => go(bucketHash(it.bucket,
                                it.key.includes('/') ? it.key.slice(0, it.key.lastIndexOf('/') + 1) : ''))}>
                              打开目录
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
              <Pager total={total} page={page} pageSize={PAGE_SIZE} onPage={setPage} />
            </>
          )}
      <PreviewDialog bucket={preview?.bucket ?? ''} objectKey={preview?.key ?? null}
        onClose={() => setPreview(null)} />
    </div>
  );
}

// ---------- recycle bin ----------

function RecyclePage() {
  const buckets = useBucketOptions();
  const [bucket, setBucket] = React.useState('');
  const [items, setItems] = React.useState<RecycleItem[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(0);
  const [err, setErr] = React.useState('');
  const [notice, setNotice] = React.useState('');
  useNoticeToast(notice);
  const [loading, setLoading] = React.useState(true);
  const [busyKey, setBusyKey] = React.useState('');
  const [purging, setPurging] = React.useState<RecycleItem | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const q = new URLSearchParams({
        limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE),
      });
      if (bucket) q.set('bucket', bucket);
      const r = await api<{ items: RecycleItem[]; total: number }>(`/api/recycle?${q}`);
      setItems(r.items ?? []); setTotal(r.total ?? 0);
    } catch (e) { setErr((e as Error).message); setItems([]); }
    finally { setLoading(false); }
  }, [bucket, page]);
  React.useEffect(() => { load(); }, [load]);

  const restore = async (it: RecycleItem) => {
    setBusyKey(`${it.bucket}/${it.key}`); setErr(''); setNotice('');
    try {
      await api('/api/recycle/restore', {
        method: 'POST', body: { bucket: it.bucket, key: it.key },
      });
      setNotice(`已恢复「${it.bucket}/${it.key}」`);
      await load();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusyKey(''); }
  };

  return (
    <div className="space-y-4">
      <PageHead title="回收站"
        desc="启用版本控制的桶删除对象后先进入回收站（删除标记），可恢复为当前版本；彻底删除后不可恢复。"
        actions={<>
          <BucketFilterSelect id="recycle-bucket" value={bucket} buckets={buckets}
            onChange={(v) => { setBucket(v); setPage(0); }} />
          <Button variant="outline" onClick={load} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />刷新
          </Button>
        </>} />
      {err && <ErrorBanner message={err} onRetry={load} />}
      {items === null
        ? <SkeletonRows rows={5} />
        : items.length === 0 && !err
          ? <EmptyState icon={<Recycle />} title="回收站是空的"
              desc="没有被删除的对象。未启用版本控制的桶删除即消失，不会进入回收站。" />
          : items.length > 0 && (
            <>
              <Card className="gap-0 overflow-hidden py-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="pl-4">已删除对象</TableHead>
                      <TableHead className="hidden md:table-cell">桶</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">大小</TableHead>
                      <TableHead className="hidden lg:table-cell">删除时间</TableHead>
                      <TableHead className="pr-4 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((it) => (
                      <TableRow key={`${it.bucket}/${it.key}/${it.version_id}`}>
                        <TableCell className="pl-4">
                          <span className="flex min-h-11 items-center gap-2.5">
                            {fileIcon(it.key)}
                            <span className="min-w-0">
                              <span className="block max-w-[42vw] truncate font-medium sm:max-w-md"
                                title={it.key}>{it.key}</span>
                              <span className="text-muted-foreground block max-w-[42vw] truncate text-sm md:hidden">
                                {it.bucket} · {fmtSize(it.size)} · 删除于 {fmtDate(it.deleted_at)}
                              </span>
                              {it.version_id && (
                                <span className="text-muted-foreground block max-w-[42vw] truncate font-mono text-sm sm:max-w-md"
                                  title={it.version_id}>
                                  版本 {it.version_id.length > 18
                                    ? `${it.version_id.slice(0, 18)}…` : it.version_id}
                                </span>
                              )}
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className="hidden max-w-44 truncate md:table-cell">{it.bucket}</TableCell>
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">{fmtSize(it.size)}</TableCell>
                        <TableCell className="text-muted-foreground hidden tabular-nums lg:table-cell">
                          {fmtDate(it.deleted_at)}
                        </TableCell>
                        <TableCell className="pr-4">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button variant="outline" size="sm"
                              disabled={busyKey === `${it.bucket}/${it.key}`}
                              onClick={() => restore(it)}>
                              {busyKey === `${it.bucket}/${it.key}`
                                ? <Spinner /> : <RotateCcw />}
                              恢复
                            </Button>
                            <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="text-destructive"
                              aria-label={`彻底删除 ${it.key}`}
                              onClick={() => setPurging(it)}><Trash2 /></Button>} /><TooltipContent>彻底删除</TooltipContent></Tooltip>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
              <Pager total={total} page={page} pageSize={PAGE_SIZE} onPage={setPage} />
            </>
          )}
      <ConfirmDialog
        open={!!purging}
        title="彻底删除这个对象？"
        desc={<>
          将永久删除回收站中的 <span className="font-mono break-all">
            {purging?.bucket}/{purging?.key}</span>
          {purging && <>（{fmtSize(purging.size)}，删除于 {fmtDate(purging.deleted_at)}）</>}，
          删除后无法再恢复。
        </>}
        confirmLabel="彻底删除"
        onClose={() => setPurging(null)}
        onConfirm={async () => {
          if (!purging) return;
          await api('/api/recycle/purge', {
            method: 'POST', body: { bucket: purging.bucket, key: purging.key },
          });
          setNotice(`已彻底删除「${purging.bucket}/${purging.key}」`);
          await load();
        }}
      />
    </div>
  );
}

// ---------- presigned share links ----------

function ShareLinksPage() {
  const [items, setItems] = React.useState<PresignedLink[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(0);
  const [err, setErr] = React.useState('');
  const [notice, setNotice] = React.useState('');
  useNoticeToast(notice);
  const [loading, setLoading] = React.useState(true);
  const [revoking, setRevoking] = React.useState<PresignedLink | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const q = new URLSearchParams({
        limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE),
      });
      const r = await api<{ items: PresignedLink[]; total: number }>(
        `/api/presigned-links?${q}`);
      setItems(r.items ?? []); setTotal(r.total ?? 0);
    } catch (e) { setErr((e as Error).message); setItems([]); }
    finally { setLoading(false); }
  }, [page]);
  React.useEffect(() => { load(); }, [load]);

  const statusOf = (it: PresignedLink): { label: string; variant: 'secondary' | 'outline' | 'destructive' } => {
    if (it.revoked) return { label: '已吊销', variant: 'destructive' };
    const t = typeof it.expires_at === 'number'
      ? (it.expires_at < 1e12 ? it.expires_at * 1000 : it.expires_at)
      : new Date(it.expires_at).getTime();
    if (Number.isFinite(t) && t <= Date.now()) return { label: '已过期', variant: 'outline' };
    return { label: '有效', variant: 'secondary' };
  };
  const absUrl = (url: string) =>
    (url.startsWith('http://') || url.startsWith('https://')
      ? url : `${window.location.origin}${url.startsWith('/') ? '' : '/'}${url}`);

  return (
    <div className="space-y-4">
      <PageHead title="分享链接"
        desc="对象浏览器里生成的预签名下载链接都在这里管理：有效期内任何人可免登录下载，吊销后立即失效。"
        actions={<Button variant="outline" onClick={load} disabled={loading}>
          <RefreshCw className={loading ? 'animate-spin' : ''} />刷新
        </Button>} />
      {err && <ErrorBanner message={err} onRetry={load} />}
      {items === null
        ? <SkeletonRows rows={5} />
        : items.length === 0 && !err
          ? <EmptyState icon={<Share2 />} title="还没有分享链接"
              desc="在对象浏览器的对象菜单里点「预签名链接」生成，生成后会出现在这里。"
              action={<Button onClick={() => go('#/buckets')}><HardDrive />去存储桶</Button>} />
          : items.length > 0 && (
            <>
              <div className="space-y-3">
                {items.map((it) => {
                  const st = statusOf(it);
                  const url = absUrl(it.url ?? '');
                  return (
                    <div key={it.id} className="bg-card space-y-2.5 rounded-lg border px-4 py-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link2 className="text-muted-foreground size-4.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate text-[0.9375rem] font-medium"
                          title={`${it.bucket}/${it.key}`}>
                          {it.bucket}/{it.key}
                        </span>
                        <Badge variant={st.variant}>{st.label}</Badge>
                      </div>
                      <p className="text-muted-foreground text-sm leading-relaxed tabular-nums">
                        创建者 {it.created_by || '—'} · 创建于 {fmtDate(it.created_at)}
                        {' · '}到期 {fmtDate(it.expires_at)}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input readOnly value={url} aria-label="分享链接"
                          className="min-w-0 flex-1 font-mono text-sm"
                          onFocus={(e) => e.target.select()} />
                        <CopyBtn text={url} label="复制链接" />
                        {!it.revoked && st.label === '有效' && (
                          <Button variant="outline" size="sm" className="text-destructive"
                            onClick={() => setRevoking(it)}>
                            <EyeOff />吊销
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <Pager total={total} page={page} pageSize={PAGE_SIZE} onPage={setPage} />
            </>
          )}
      <ConfirmDialog
        open={!!revoking}
        title="吊销这个分享链接？"
        desc={<>
          吊销后 <span className="font-mono break-all">{revoking?.bucket}/{revoking?.key}</span>
          {' '}的链接立即失效，已发出但未过期的链接也无法再下载。此操作不可撤销，需要时可重新生成。
        </>}
        confirmLabel="吊销链接"
        onClose={() => setRevoking(null)}
        onConfirm={async () => {
          if (!revoking) return;
          await api(`/api/presigned-links/${revoking.id}`, { method: 'DELETE' });
          setNotice('分享链接已吊销');
          await load();
        }}
      />
    </div>
  );
}

// ---------- storage lens (analytics) ----------

interface LensEntry { label: string; bytes: number; objects: number }

function lensEntries(raw: unknown, emptyLabel = '（无前缀 / 根目录）'): LensEntry[] {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const fromObj = (label: string, o: Record<string, unknown>): LensEntry => ({
    label: String(o.bucket ?? o.prefix ?? o.ext ?? o.extension ?? o.name ?? o.key ?? label ?? '—'),
    bytes: num(o.bytes ?? o.total_bytes ?? o.size),
    objects: num(o.objects ?? o.count ?? o.object_count),
  });
  let list: LensEntry[] = [];
  if (Array.isArray(raw)) {
    list = raw.map((r) => (r && typeof r === 'object'
      ? fromObj('', r as Record<string, unknown>)
      : { label: String(r), bytes: 0, objects: 0 }));
  } else if (raw && typeof raw === 'object') {
    list = Object.entries(raw as Record<string, unknown>).map(([k, v]) => (
      typeof v === 'number'
        ? { label: k, bytes: v, objects: 0 }
        : fromObj(k, (v ?? {}) as Record<string, unknown>)
    ));
  }
  return list
    .map((e) => ({ ...e, label: e.label === '' ? emptyLabel : e.label }))
    .sort((a, b) => b.bytes - a.bytes);
}

function LensBars({ title, entries, emptyText }: {
  title: string; entries: LensEntry[]; emptyText: string;
}) {
  const max = Math.max(...entries.map((e) => e.bytes), 1);
  const totalBytes = entries.reduce((s, e) => s + e.bytes, 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {entries.length === 0
          ? <p className="text-muted-foreground text-[0.9375rem]">{emptyText}</p>
          : entries.slice(0, 15).map((e) => (
            <div key={e.label} className="space-y-1.5">
              <div className="flex flex-wrap items-baseline gap-x-3 text-[0.9375rem]">
                <span className="min-w-0 flex-1 truncate font-medium" title={e.label}>{e.label}</span>
                <span className="text-muted-foreground shrink-0 text-sm tabular-nums">
                  {fmtSize(e.bytes)}
                  {totalBytes > 0 && ` · ${((e.bytes / totalBytes) * 100).toFixed(1)}%`}
                  {e.objects > 0 && ` · ${fmtNum(e.objects)} 个对象`}
                </span>
              </div>
              <div className="bg-muted h-2.5 overflow-hidden rounded-full" role="img"
                aria-label={`${e.label} ${fmtSize(e.bytes)}`}>
                <div className="bg-primary h-full rounded-full"
                  style={{ width: `${Math.max(1.5, (e.bytes / max) * 100)}%` }} />
              </div>
            </div>
          ))}
        {entries.length > 15 && (
          <p className="text-muted-foreground text-sm">
            仅显示容量最大的 15 项，共 {fmtNum(entries.length)} 项。
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function LensPage() {
  const buckets = useBucketOptions();
  const [bucket, setBucket] = React.useState('');
  const [data, setData] = React.useState<{
    total_bytes: number; total_objects: number;
    by_bucket: unknown; by_prefix: unknown; by_ext: unknown;
  } | null>(null);
  const [err, setErr] = React.useState('');
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const q = bucket ? `?bucket=${encodeURIComponent(bucket)}` : '';
      setData(await api(`/api/stats/lens${q}`));
    } catch (e) { setErr((e as Error).message); setData(null); }
    finally { setLoading(false); }
  }, [bucket]);
  React.useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-4">
      <PageHead title="数据分析"
        desc="Storage Lens：按桶、目录前缀与扩展名看容量都花在哪，找大文件与冷数据。"
        actions={<>
          <BucketFilterSelect id="lens-bucket" value={bucket} buckets={buckets}
            onChange={setBucket} />
          <Button variant="outline" onClick={load} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />刷新
          </Button>
        </>} />
      {err && <ErrorBanner message={err} onRetry={load} />}
      {loading && !data
        ? <SkeletonRows rows={5} />
        : data && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <Card className="gap-2 py-4 sm:py-5">
                <CardContent className="space-y-1.5">
                  <p className="text-muted-foreground flex items-center gap-2 text-sm font-medium [&_svg]:size-4.5">
                    <Database />{bucket ? `桶「${bucket}」容量` : '总容量'}
                  </p>
                  <p className="text-2xl font-semibold tracking-tight tabular-nums sm:text-[1.75rem]">
                    {fmtSize(data.total_bytes)}
                  </p>
                  <p className="text-muted-foreground truncate text-sm tabular-nums">
                    {fmtNum(data.total_bytes)} B
                  </p>
                </CardContent>
              </Card>
              <Card className="gap-2 py-4 sm:py-5">
                <CardContent className="space-y-1.5">
                  <p className="text-muted-foreground flex items-center gap-2 text-sm font-medium [&_svg]:size-4.5">
                    <Layers />对象总数
                  </p>
                  <p className="text-2xl font-semibold tracking-tight tabular-nums sm:text-[1.75rem]">
                    {fmtNum(data.total_objects)}
                  </p>
                  <p className="text-muted-foreground truncate text-sm">Objects</p>
                </CardContent>
              </Card>
            </div>
            <div className="grid gap-4 xl:grid-cols-2">
              {!bucket && (
                <LensBars title="按存储桶" entries={lensEntries(data.by_bucket)}
                  emptyText="暂无桶数据。" />
              )}
              <LensBars title="按目录前缀" entries={lensEntries(data.by_prefix)}
                emptyText="暂无前缀数据（对象都在根目录或暂无对象）。" />
              <LensBars title="按扩展名" entries={lensEntries(data.by_ext, '（无扩展名）')}
                emptyText="暂无扩展名数据。" />
            </div>
          </>
        )}
    </div>
  );
}

// ---------- access keys ----------

function AccessKeysPage({ isAdmin }: { isAdmin: boolean }) {
  const [keys, setKeys] = React.useState<AccessKey[] | null>(null);
  const [err, setErr] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [description, setDescription] = React.useState('');
  const [permission, setPermission] = React.useState<KeyPermission>('full');
  const [allBuckets, setAllBuckets] = React.useState<Bucket[]>([]);
  const [scopedBuckets, setScopedBuckets] = React.useState<string[]>([]);
  const [created, setCreated] = React.useState<CreatedAccessKey | null>(null);
  const [createErr, setCreateErr] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [deleting, setDeleting] = React.useState<AccessKey | null>(null);
  const endpoint = window.location.origin;

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try { setKeys(await api<AccessKey[]>('/api/access-keys')); }
    catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  }, []);
  React.useEffect(() => { load(); }, [load ]);

  const openCreate = async () => {
    setCreateErr(''); setCreated(null); setPermission('full'); setScopedBuckets([]);
    setCreateOpen(true);
    try { setAllBuckets(await api<Bucket[]>('/api/buckets')); } catch { setAllBuckets([]); }
  };

  const create = async () => {
    setBusy(true); setCreateErr('');
    try {
      const data = await api<CreatedAccessKey>('/api/access-keys', {
        method: 'POST',
        body: {
          description: description.trim(),
          permission,
          // full ignores buckets; empty selection = all buckets (null).
          buckets: permission === 'full' || scopedBuckets.length === 0 ? null : scopedBuckets,
        },
      });
      setCreated(data);
      await load();
    } catch (e) { setCreateErr((e as Error).message); } finally { setBusy(false); }
  };

  const closeCreate = () => {
    setCreateOpen(false); setCreated(null); setDescription(''); setCreateErr('');
    setPermission('full'); setScopedBuckets([]);
  };

  return (
    <div className="space-y-4">
      <PageHead title="Access Key" desc="S3 客户端（aws-cli、rclone、SDK 等）用 Access Key + Secret Key 以 SigV4 签名访问。"
        actions={<>
          <Button variant="outline" onClick={load} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />刷新
          </Button>
          <Button onClick={openCreate}>
            <Plus />新建 Access Key
          </Button>
        </>} />
      {err && <ErrorBanner message={err} onRetry={load} />}
      {loading && !keys
        ? <SkeletonRows />
        : keys && keys.length === 0
          ? <EmptyState icon={<KeyRound />} title="还没有 Access Key"
              desc="创建一个后，即可用 S3 客户端连接本服务进行读写。Secret 只在创建时显示一次。"
              action={<Button onClick={openCreate}><Plus />新建 Access Key</Button>} />
          : (
            <Card className="gap-0 overflow-hidden py-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Access Key</TableHead>
                    <TableHead className="hidden md:table-cell">描述</TableHead>
                    <TableHead className="hidden sm:table-cell">权限</TableHead>
                    <TableHead className="hidden lg:table-cell">桶范围</TableHead>
                    {isAdmin && <TableHead className="hidden lg:table-cell">所有者</TableHead>}
                    <TableHead className="hidden lg:table-cell">创建时间</TableHead>
                    <TableHead className="hidden lg:table-cell">最后使用</TableHead>
                    <TableHead className="pr-4 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(keys ?? []).map((k) => (
                    <TableRow key={k.id}>
                      <TableCell className="pl-4">
                        <span className="flex min-h-11 items-center gap-2">
                          <span className="max-w-[40vw] truncate font-mono text-sm font-medium sm:max-w-none">{k.access_key}</span>
                          <CopyBtn text={k.access_key} className="shrink-0" />
                        </span>
                        <span className="text-muted-foreground block max-w-[68vw] text-sm break-words md:hidden">
                          {k.description || '无描述'} · {PERMISSION_LABEL[k.permission ?? 'full']}
                          {k.buckets && k.buckets.length > 0 ? ` · 限 ${k.buckets.join('、')}` : ' · 全部桶'}
                          {isAdmin && k.owner ? ` · ${k.owner}` : ''} · {fmtDate(k.created_at)}
                        </span>
                      </TableCell>
                      <TableCell className="hidden max-w-56 truncate md:table-cell">{k.description || '—'}</TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <Badge variant={(k.permission ?? 'full') === 'full' ? 'secondary' : 'outline'}>
                          {PERMISSION_LABEL[k.permission ?? 'full']}
                        </Badge>
                      </TableCell>
                      <TableCell className="hidden max-w-48 lg:table-cell">
                        {k.buckets && k.buckets.length > 0
                          ? <span className="break-all">{k.buckets.join('、')}</span>
                          : '全部桶'}
                      </TableCell>
                      {isAdmin && <TableCell className="hidden lg:table-cell">{k.owner ?? '—'}</TableCell>}
                      <TableCell className="text-muted-foreground hidden tabular-nums lg:table-cell">{fmtDate(k.created_at)}</TableCell>
                      <TableCell className="text-muted-foreground hidden tabular-nums lg:table-cell">
                        {k.last_used_at ? fmtDate(k.last_used_at) : '从未使用'}
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="text-destructive"
                          aria-label={`删除 Access Key ${k.access_key}`}
                          onClick={() => setDeleting(k)}><Trash2 /></Button>} /><TooltipContent>删除</TooltipContent></Tooltip>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">S3 接入信息</CardTitle>
          <CardDescription className="text-[0.9375rem] leading-relaxed">
            Endpoint 与管理端同端口，path-style 寻址。把下面的地址填到 S3 客户端，再配上 Access Key 与 Secret Key。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <SecretRow label="Endpoint" value={endpoint} />
          <SecretRow label="寻址方式" value="path-style" />
          <div className="space-y-2">
            <p className="text-sm font-medium">aws-cli 示例（先用 aws configure 填入密钥）</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="bg-muted min-w-0 flex-1 rounded-md px-3 py-2.5 font-mono text-sm break-all">
                aws s3 --endpoint-url {endpoint} ls
              </code>
              <CopyBtn text={`aws s3 --endpoint-url ${endpoint} ls`} />
            </div>
          </div>
        </CardContent>
      </Card>

      <Dialog open={createOpen} onOpenChange={(o) => !o && !busy && closeCreate()}>
        <DialogContent className="sm:max-w-xl">
          {created ? (
            <>
              <DialogHeader>
                <DialogTitle>Access Key 已创建</DialogTitle>
                <DialogDescription className="text-[0.9375rem] leading-relaxed">
                  请立即复制保存下面两项，关闭后 Secret Key 无法再查看。
                </DialogDescription>
              </DialogHeader>
              <Alert>
                <TriangleAlert className="size-5" />
                <AlertTitle>Secret Key 只显示这一次</AlertTitle>
                <AlertDescription>
                  丢失只能删除此 Key 后重新创建；也不要把 Secret 提交到代码仓库或发给他人。
                </AlertDescription>
              </Alert>
              <div className="space-y-2.5">
                <SecretRow label="Access Key" value={created.access_key} />
                <SecretRow label="Secret Key" value={created.secret_key} />
              </div>
              <DialogFooter>
                <Button onClick={closeCreate}><Check />我已保存，关闭</Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>新建 Access Key</DialogTitle>
                <DialogDescription className="text-[0.9375rem] leading-relaxed">
                  描述用于区分用途（如「备份脚本」「rclone」），可留空。Secret 只在创建成功时显示一次。
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={(e) => { e.preventDefault(); create(); }} className="space-y-3">
                <div className="space-y-2">
                  <Label htmlFor="key-desc" className="text-sm font-medium">描述（可选）</Label>
                  <Input id="key-desc" value={description} autoFocus autoComplete="off"
                    onChange={(e) => setDescription(e.target.value)} placeholder="如：备份脚本" />
                </div>
                <FormSelect id="key-permission" label="权限" value={permission}
                  onChange={(v) => setPermission(v)}
                  options={[
                    { value: 'full', label: '全权限（可管理桶与全部对象）' },
                    { value: 'readonly', label: '只读（只能列出与下载）' },
                    { value: 'readwrite', label: '读写（可上传/下载/删除对象，不能管理桶）' },
                  ]}
                  hint={permission === 'full'
                    ? '全权限可访问你名下的全部桶，桶范围设置不生效。'
                    : '只读/读写可再限定桶范围；不选任何桶 = 全部桶。'} />
                {permission !== 'full' && (
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">
                      指定桶（可选，已选 {scopedBuckets.length} 个，空 = 全部桶）
                    </legend>
                    {allBuckets.length === 0
                      ? <p className="text-muted-foreground text-sm leading-relaxed">
                          暂无可选的桶，创建后将可访问全部桶（之后新建的桶也在范围内）。
                        </p>
                      : (
                        <div className="max-h-44 space-y-1 overflow-y-auto rounded-md border p-1.5">
                          {allBuckets.map((b) => {
                            const checked = scopedBuckets.includes(b.name);
                            return (
                              <Label key={b.name} htmlFor={`scope-bucket-${b.name}`}
                                className="hover:bg-muted/50 flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[0.9375rem]">
                                <Checkbox id={`scope-bucket-${b.name}`} checked={checked} aria-label={`选择桶 ${b.name}`}
                                  className="size-5 shrink-0"
                                  onCheckedChange={(c) => setScopedBuckets((s) => c
                                    ? [...s, b.name] : s.filter((x) => x !== b.name))} />
                                <span className="min-w-0 flex-1 truncate">{b.name}</span>
                                {b.owner && <span className="text-muted-foreground shrink-0 text-sm">{b.owner}</span>}
                              </Label>
                            );
                          })}
                        </div>
                      )}
                  </fieldset>
                )}
                {createErr && <ErrorText>{createErr}</ErrorText>}
                <DialogFooter>
                  <Button type="button" variant="outline" disabled={busy} onClick={closeCreate}>取消</Button>
                  <Button type="submit" disabled={busy}>
                    {busy && <Spinner />}创建
                  </Button>
                </DialogFooter>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleting}
        title="删除 Access Key？"
        desc={<>将删除 <span className="font-mono break-all">{deleting?.access_key}</span>
          {deleting?.description && <>（{deleting.description}）</>}，
          正在使用它的 S3 客户端将立即无法访问。删除后不可恢复。</>}
        confirmLabel="删除 Key"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          await api(`/api/access-keys/${deleting.id}`, { method: 'DELETE' });
          await load();
        }}
      />
    </div>
  );
}

// ---------- users (admin only) ----------

function UsersPage({ currentUserId }: { currentUserId: number }) {
  const [users, setUsers] = React.useState<ManagedUser[] | null>(null);
  const [err, setErr] = React.useState('');
  const [notice, setNotice] = React.useState('');
  useNoticeToast(notice);
  const [loading, setLoading] = React.useState(true);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [form, setForm] = React.useState<{ username: string; password: string; role: Role }>(
    { username: '', password: '', role: 'user' });
  const [createErr, setCreateErr] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [rowBusy, setRowBusy] = React.useState(0);
  const [deleting, setDeleting] = React.useState<ManagedUser | null>(null);
  const [resetting, setResetting] = React.useState<ManagedUser | null>(null);
  const [resetPw, setResetPw] = React.useState('');
  const [resetErr, setResetErr] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [policyUser, setPolicyUser] = React.useState<ManagedUser | null>(null);
  const [policyText, setPolicyText] = React.useState('');
  const [policyErr, setPolicyErr] = React.useState('');

  const openPolicy = (u: ManagedUser) => {
    setPolicyErr('');
    setPolicyText(u.policy
      ? (typeof u.policy === 'string' ? u.policy : JSON.stringify(u.policy, null, 2))
      : '');
    setPolicyUser(u);
  };

  const savePolicy = async (clear: boolean) => {
    if (!policyUser) return;
    let policy: unknown = null;
    if (!clear) {
      const text = policyText.trim();
      if (!text) { setPolicyErr('策略为空：要清除策略请点「清除策略」'); return; }
      try { policy = JSON.parse(text); }
      catch (e) { setPolicyErr(`JSON 格式错误：${(e as Error).message}`); return; }
      const stmts = (policy as { Statement?: unknown }).Statement;
      if (!policy || typeof policy !== 'object' || !Array.isArray(stmts) || stmts.length === 0) {
        setPolicyErr('策略须为 JSON 对象且包含非空 Statement 数组');
        return;
      }
      for (const st of stmts as { Effect?: unknown }[]) {
        if (st.Effect !== 'Allow' && st.Effect !== 'Deny') {
          setPolicyErr('每条 Statement 的 Effect 须为 Allow 或 Deny');
          return;
        }
      }
    }
    setBusy(true); setPolicyErr('');
    try {
      await api(`/api/users/${policyUser.id}/policy`, {
        method: 'PUT', body: { policy },
      });
      setNotice(clear
        ? `用户「${policyUser.username}」的 IAM 策略已清除`
        : `用户「${policyUser.username}」的 IAM 策略已保存`);
      setPolicyUser(null);
      await load();
    } catch (e) { setPolicyErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try { setUsers(await api<ManagedUser[]>('/api/users')); }
    catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  }, []);
  React.useEffect(() => { load(); }, [load ]);

  const patch = async (u: ManagedUser, body: { role?: Role; disabled?: boolean }, msg: string) => {
    setRowBusy(u.id); setErr(''); setNotice('');
    try {
      await api(`/api/users/${u.id}`, { method: 'PATCH', body });
      setNotice(msg);
      await load();
    } catch (e) { setErr((e as Error).message); await load(); } finally { setRowBusy(0); }
  };

  const create = async () => {
    if (!form.username.trim()) { setCreateErr('请输入用户名'); return; }
    if (form.password.length < 6) { setCreateErr('密码至少 6 位'); return; }
    setBusy(true); setCreateErr('');
    try {
      await api('/api/users', {
        method: 'POST',
        body: { username: form.username.trim(), password: form.password, role: form.role },
      });
      setCreateOpen(false);
      setNotice(`用户「${form.username.trim()}」已创建（${ROLE_LABEL[form.role]}）`);
      setForm({ username: '', password: '', role: 'user' });
      await load();
    } catch (e) { setCreateErr((e as Error).message); } finally { setBusy(false); }
  };

  const doReset = async () => {
    if (!resetting) return;
    if (resetPw && resetPw.length < 6) { setResetErr('新密码至少 6 位，或留空由系统生成'); return; }
    setBusy(true); setResetErr('');
    try {
      const r = await api<{ password: string }>(`/api/users/${resetting.id}/reset-password`, {
        method: 'POST', body: resetPw ? { new_password: resetPw } : {},
      });
      setNewPassword(r.password);
    } catch (e) { setResetErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <PageHead title="用户管理"
        desc="管理员可见全部用户与桶；普通用户只能看/管自己拥有的桶与自己的 Access Key。停用后该用户不能登录，现有会话立即失效。"
        actions={<>
          <Button variant="outline" onClick={load} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />刷新
          </Button>
          <Button onClick={() => { setCreateErr(''); setCreateOpen(true); }}>
            <UserPlus />新建用户
          </Button>
        </>} />
      {err && <ErrorBanner message={err} onRetry={load} />}
      {loading && !users
        ? <SkeletonRows />
        : users && users.length === 0
          ? <EmptyState icon={<Users />} title="还没有用户" desc="新建一个普通用户后，对方即可登录并管理自己的桶。"
              action={<Button onClick={() => setCreateOpen(true)}><UserPlus />新建用户</Button>} />
          : (
            <>
            {/* Mobile: stacked cards so every control stays reachable. */}
            <div className="space-y-3 sm:hidden">
              {(users ?? []).map((u) => (
                <div key={u.id} className={cn('bg-card space-y-3 rounded-lg border px-4 py-3.5',
                  u.disabled && 'opacity-70')}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[0.9375rem] font-semibold">{u.username}</span>
                    {u.id === currentUserId && <Badge variant="secondary">我</Badge>}
                    {u.disabled && <Badge variant="destructive">已停用</Badge>}
                    {!!u.policy && <Badge variant="outline">有 IAM 策略</Badge>}
                  </div>
                  <p className="text-muted-foreground text-sm tabular-nums">
                    {ROLE_LABEL[u.role]} · {fmtNum(u.bucket_count)} 个桶 · 创建于 {fmtDate(u.created_at)}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select items={[
                      { value: 'admin', label: '管理员' },
                      { value: 'user', label: '普通用户' },
                    ]} value={u.role} disabled={rowBusy === u.id}
                      onValueChange={(v) => {
                        if (v && v !== u.role) {
                          patch(u, { role: v as Role }, `「${u.username}」角色已改为${ROLE_LABEL[v as Role]}`);
                        }
                      }}>
                      <SelectTrigger className="w-36" aria-label={`修改 ${u.username} 的角色`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="admin">管理员</SelectItem>
                        <SelectItem value="user">普通用户</SelectItem>
                      </SelectContent>
                    </Select>
                    <Label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm font-medium">
                      <Switch checked={!u.disabled} disabled={rowBusy === u.id}
                        aria-label={`${u.disabled ? '启用' : '停用'}用户 ${u.username}`}
                        onCheckedChange={(c) => patch(u, { disabled: !c },
                          c ? `用户「${u.username}」已启用` : `用户「${u.username}」已停用，现有会话失效`)} />
                      {u.disabled ? '停用' : '启用'}
                    </Label>
                    <span className="ml-auto flex gap-1">
                      <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`编辑 ${u.username} 的 IAM 策略`} onClick={() => openPolicy(u)}><ShieldCheck /></Button>} /><TooltipContent>IAM 策略</TooltipContent></Tooltip>
                      <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`重置 ${u.username} 的密码`}
                        onClick={() => { setResetPw(''); setResetErr(''); setNewPassword(''); setResetting(u); }}>
                        <KeyRound />
                      </Button>} /><TooltipContent>重置密码</TooltipContent></Tooltip>
                      <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="text-destructive"
                        aria-label={`删除用户 ${u.username}`}
                        onClick={() => setDeleting(u)}><Trash2 /></Button>} /><TooltipContent>删除用户</TooltipContent></Tooltip>
                    </span>
                  </div>
                </div>
              ))}
            </div>
            <Card className="hidden gap-0 overflow-hidden py-0 sm:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">用户名</TableHead>
                    <TableHead>角色</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className="text-right">桶数</TableHead>
                    <TableHead className="hidden lg:table-cell">创建时间</TableHead>
                    <TableHead className="pr-4 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(users ?? []).map((u) => (
                    <TableRow key={u.id} className={u.disabled ? 'opacity-60' : undefined}>
                      <TableCell className="pl-4">
                        <span className="flex min-h-11 flex-wrap items-center gap-2">
                          <span className="max-w-[36vw] truncate font-medium sm:max-w-48">{u.username}</span>
                          {u.id === currentUserId && <Badge variant="secondary">我</Badge>}
                          {u.disabled && <Badge variant="destructive">已停用</Badge>}
                          {!!u.policy && <Badge variant="outline">有 IAM 策略</Badge>}
                        </span>
                        <span className="text-muted-foreground block text-sm lg:hidden">
                          {fmtNum(u.bucket_count)} 个桶 · {fmtDate(u.created_at)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Select items={[
                          { value: 'admin', label: '管理员' },
                          { value: 'user', label: '普通用户' },
                        ]} value={u.role} disabled={rowBusy === u.id}
                          onValueChange={(v) => {
                            if (v && v !== u.role) {
                              patch(u, { role: v as Role },
                                `「${u.username}」角色已改为${ROLE_LABEL[v as Role]}`);
                            }
                          }}>
                          <SelectTrigger className="w-32" aria-label={`修改 ${u.username} 的角色`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="admin">管理员</SelectItem>
                            <SelectItem value="user">普通用户</SelectItem>
                          </SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell>
                        <Label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm font-medium">
                          <Switch checked={!u.disabled} disabled={rowBusy === u.id}
                            aria-label={`${u.disabled ? '启用' : '停用'}用户 ${u.username}`}
                            onCheckedChange={(c) => patch(u, { disabled: !c },
                              c ? `用户「${u.username}」已启用` : `用户「${u.username}」已停用，现有会话失效`)} />
                          {u.disabled ? '停用' : '启用'}
                        </Label>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{fmtNum(u.bucket_count)}</TableCell>
                      <TableCell className="text-muted-foreground hidden tabular-nums lg:table-cell">
                        {fmtDate(u.created_at)}
                      </TableCell>
                      <TableCell className="pr-4">
                        <div className="flex justify-end gap-1">
                          <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`编辑 ${u.username} 的 IAM 策略`} onClick={() => openPolicy(u)}><ShieldCheck /></Button>} /><TooltipContent>IAM 策略</TooltipContent></Tooltip>
                          <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={`重置 ${u.username} 的密码`}
                            onClick={() => { setResetPw(''); setResetErr(''); setNewPassword(''); setResetting(u); }}>
                            <KeyRound />
                          </Button>} /><TooltipContent>重置密码</TooltipContent></Tooltip>
                          <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="text-destructive"
                            aria-label={`删除用户 ${u.username}`}
                            onClick={() => setDeleting(u)}><Trash2 /></Button>} /><TooltipContent>删除用户</TooltipContent></Tooltip>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
            </>
          )}
      <p className="text-muted-foreground text-sm leading-relaxed">
        删除用户前须先处理其名下的桶（拥有桶时服务端返回 409 并拒绝）；不能删除自己，也不能删除最后一个管理员。
      </p>

      <Dialog open={createOpen} onOpenChange={(o) => !busy && setCreateOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建用户</DialogTitle>
            <DialogDescription className="text-[0.9375rem] leading-relaxed">
              普通用户登录后只能看到自己的桶与 Access Key；管理员可看到全部并管理用户。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); create(); }} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="new-username" className="text-sm font-medium">用户名</Label>
              <Input id="new-username" value={form.username} autoFocus autoComplete="off"
                onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder="如：alice" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-user-password" className="text-sm font-medium">初始密码（至少 6 位）</Label>
              <Input id="new-user-password" type="password" value={form.password} autoComplete="new-password"
                onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </div>
            <FormSelect id="new-user-role" label="角色" value={form.role}
              onChange={(v) => setForm({ ...form, role: v })}
              options={[
                { value: 'user', label: '普通用户' },
                { value: 'admin', label: '管理员' },
              ]} />
            {createErr && <ErrorText>{createErr}</ErrorText>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setCreateOpen(false)}>取消</Button>
              <Button type="submit" disabled={busy || !form.username.trim() || !form.password}>
                {busy && <Spinner />}创建用户
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!resetting} onOpenChange={(o) => !o && !busy && setResetting(null)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>重置密码{resetting ? `「${resetting.username}」` : ''}</DialogTitle>
            <DialogDescription className="text-[0.9375rem] leading-relaxed">
              {newPassword
                ? '新密码只显示这一次，请立即复制并转交该用户。'
                : '可指定新密码，或留空由系统生成一个并只显示一次。重置后该用户需用新密码重新登录。'}
            </DialogDescription>
          </DialogHeader>
          {newPassword ? (
            <>
              <Alert>
                <TriangleAlert className="size-5" />
                <AlertTitle>新密码只显示这一次</AlertTitle>
                <AlertDescription>关闭后无法再查看，只能再次重置。</AlertDescription>
              </Alert>
              <SecretRow label="新密码" value={newPassword} />
              <DialogFooter>
                <Button onClick={() => setResetting(null)}><Check />我已保存，关闭</Button>
              </DialogFooter>
            </>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); doReset(); }} className="space-y-3">
              <div className="space-y-2">
                <Label htmlFor="reset-password" className="text-sm font-medium">新密码（可选，留空自动生成）</Label>
                <Input id="reset-password" type="password" value={resetPw} autoFocus autoComplete="new-password"
                  onChange={(e) => setResetPw(e.target.value)} placeholder="留空 = 系统生成" />
              </div>
              {resetErr && <ErrorText>{resetErr}</ErrorText>}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setResetting(null)}>取消</Button>
                <Button type="submit" disabled={busy}>
                  {busy && <Spinner />}重置密码
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!policyUser} onOpenChange={(o) => !o && !busy && setPolicyUser(null)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>IAM 策略{policyUser ? `「${policyUser.username}」` : ''}</DialogTitle>
            <DialogDescription className="text-[0.9375rem] leading-relaxed">
              用户级策略与桶策略一起决定该用户（含其 Access Key）的访问权限，Deny 优先。
              Action 如 s3:GetObject / s3:PutObject / s3:DeleteObject / s3:ListBucket / s3:*，
              Resource 用 arn:aws:s3:::桶名 或 arn:aws:s3:::桶名/*。无策略 = 按角色默认权限。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => setPolicyText(JSON.stringify({
                Version: '2012-10-17',
                Statement: [{
                  Sid: 'ReadOnlyOneBucket', Effect: 'Allow',
                  Action: ['s3:GetObject', 's3:ListBucket'],
                  Resource: ['arn:aws:s3:::my-bucket', 'arn:aws:s3:::my-bucket/*'],
                }],
              }, null, 2))}>模板：只读指定桶</Button>
              <Button variant="outline" size="sm" onClick={() => setPolicyText(JSON.stringify({
                Version: '2012-10-17',
                Statement: [{
                  Sid: 'DenyDelete', Effect: 'Deny',
                  Action: ['s3:DeleteObject', 's3:DeleteBucket'],
                  Resource: ['arn:aws:s3:::*', 'arn:aws:s3:::*/*'],
                }],
              }, null, 2))}>模板：禁止删除</Button>
              <Button variant="outline" size="sm" onClick={() => setPolicyText(JSON.stringify({
                Version: '2012-10-17',
                Statement: [{
                  Sid: 'DenyOutsideNetwork', Effect: 'Deny',
                  Action: ['s3:*'],
                  Resource: ['arn:aws:s3:::*', 'arn:aws:s3:::*/*'],
                  Condition: { NotIpAddress: { 'aws:SourceIp': ['203.0.113.0/24'] } },
                }],
              }, null, 2))}>模板：限 IP 访问</Button>
            </div>
            <p className="text-muted-foreground text-sm leading-relaxed">
              模板里的 my-bucket、203.0.113.0/24 请换成真实桶名与你的出口网段。
            </p>
            <div className="space-y-2">
              <Label htmlFor="user-policy" className="text-sm font-medium">
                策略 JSON{policyUser && !policyUser.policy ? '（当前无策略）' : ''}
              </Label>
              <Textarea id="user-policy" value={policyText} spellCheck={false}
                onChange={(e) => setPolicyText(e.target.value)}
                placeholder={'{\n  "Version": "2012-10-17",\n  "Statement": [ … ]\n}'}
                className="min-h-56 font-mono text-base leading-relaxed sm:text-sm" />
            </div>
            {policyErr && <ErrorText>{policyErr}</ErrorText>}
          </div>
          <DialogFooter>
            <Button variant="outline" className="text-destructive" disabled={busy}
              onClick={() => savePolicy(true)}>清除策略</Button>
            <Button variant="outline" disabled={busy} onClick={() => setPolicyUser(null)}>取消</Button>
            <Button disabled={busy} onClick={() => savePolicy(false)}>
              {busy && <Spinner />}保存策略
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleting}
        title={`删除用户「${deleting?.username ?? ''}」？`}
        desc={<>
          删除后该用户无法登录，其 Access Key 一并失效，不可恢复。
          {deleting && deleting.bucket_count > 0 && <>
            {' '}该用户名下还有 {fmtNum(deleting.bucket_count)} 个桶，服务端会拒绝删除（409），请先转移或删除这些桶。
          </>}
          {deleting?.id === currentUserId && ' 这是你自己的账号，服务端会拒绝删除。'}
        </>}
        confirmLabel="删除用户"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          await api(`/api/users/${deleting.id}`, { method: 'DELETE' });
          setNotice(`用户「${deleting.username}」已删除`);
          await load();
        }}
      />
    </div>
  );
}

// ---------- bucket settings: versioning / policy / lifecycle ----------

const policyTemplate = (bucket: string, kind: 'public-read' | 'public-read-list' | 'public-read-ip') => JSON.stringify({
  Version: '2012-10-17',
  Statement: kind === 'public-read'
    ? [{
      Sid: 'PublicReadGetObject', Effect: 'Allow', Principal: '*',
      Action: ['s3:GetObject'], Resource: [`arn:aws:s3:::${bucket}/*`],
    }]
    : kind === 'public-read-ip'
      ? [{
        // 把 203.0.113.0/24 换成你自己的出口网段 / 单 IP（如 1.2.3.4/32）。
        Sid: 'PublicReadFromMyNetwork', Effect: 'Allow', Principal: '*',
        Action: ['s3:GetObject'], Resource: [`arn:aws:s3:::${bucket}/*`],
        Condition: { IpAddress: { 'aws:SourceIp': ['203.0.113.0/24'] } },
      }]
      : [
        {
          Sid: 'PublicReadGetObject', Effect: 'Allow', Principal: '*',
          Action: ['s3:GetObject'], Resource: [`arn:aws:s3:::${bucket}/*`],
        },
        {
          Sid: 'PublicListBucket', Effect: 'Allow', Principal: '*',
          Action: ['s3:ListBucket'], Resource: [`arn:aws:s3:::${bucket}`],
        },
      ],
}, null, 2);

interface RuleDraft {
  prefix: string; expire: string; expireDate: string; abort: string; noncurrent: string;
  tagKey: string; tagValue: string;
}
const emptyRule = (): RuleDraft => ({
  prefix: '', expire: '', expireDate: '', abort: '', noncurrent: '', tagKey: '', tagValue: '',
});
const numOr0 = (s: string) => {
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

function BucketSettingsPage({ bucket, tab }: { bucket: string; tab: string }) {
  const activeTab = ['versioning', 'policy', 'lifecycle', 'advanced'].includes(tab) ? tab : 'versioning';
  const [versioning, setVersioning] = React.useState<VersioningStatus | null>(null);
  const [policyText, setPolicyText] = React.useState('');
  const [policyLoaded, setPolicyLoaded] = React.useState(false);
  const [rules, setRules] = React.useState<RuleDraft[]>([]);
  const [err, setErr] = React.useState('');
  const [notice, setNotice] = React.useState('');
  useNoticeToast(notice);
  const [busy, setBusy] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [config, setConfig] = React.useState<BucketConfig | null>(null);
  const [quotaGb, setQuotaGb] = React.useState('');
  const [quotaObjects, setQuotaObjects] = React.useState('');
  const [corsText, setCorsText] = React.useState('');
  const [siteEnabled, setSiteEnabled] = React.useState(false);
  const [siteIndex, setSiteIndex] = React.useState('index.html');
  const [siteError, setSiteError] = React.useState('');
  const [lockDays, setLockDays] = React.useState('');
  const [encryption, setEncryption] = React.useState(false);
  const [repEnabled, setRepEnabled] = React.useState(false);
  const [repTarget, setRepTarget] = React.useState('');
  const [repPrefix, setRepPrefix] = React.useState('');
  const [repDeleteSync, setRepDeleteSync] = React.useState(false);
  const [hookUrl, setHookUrl] = React.useState('');
  const [hookPrefix, setHookPrefix] = React.useState('');
  const [hookSuffix, setHookSuffix] = React.useState('');
  const [hookPut, setHookPut] = React.useState(true);
  const [hookDelete, setHookDelete] = React.useState(true);
  const [invEnabled, setInvEnabled] = React.useState(false);
  const [invTarget, setInvTarget] = React.useState('');
  const [invPrefix, setInvPrefix] = React.useState('');
  const [allBuckets, setAllBuckets] = React.useState<Bucket[]>([]);

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const [v, p, l, cfg, bl] = await Promise.all([
        api<{ status: VersioningStatus }>(`${bucketPath(bucket)}/versioning`),
        api<{ policy: unknown }>(`${bucketPath(bucket)}/policy`),
        api<{ rules: LifecycleRule[] }>(`${bucketPath(bucket)}/lifecycle`),
        api<BucketConfig>(`${bucketPath(bucket)}/config`),
        api<Bucket[]>('/api/buckets').catch(() => [] as Bucket[]),
      ]);
      setConfig(cfg);
      setAllBuckets(bl);
      setQuotaGb(cfg.quota_bytes != null ? String(cfg.quota_bytes / 1024 ** 3) : '');
      setQuotaObjects(cfg.quota_objects != null ? String(cfg.quota_objects) : '');
      setCorsText(cfg.cors ? JSON.stringify(cfg.cors, null, 2) : '');
      setSiteEnabled(!!cfg.website && cfg.website.enabled !== false);
      setSiteIndex(cfg.website?.index ?? 'index.html');
      setSiteError(cfg.website?.error ?? '');
      setLockDays(cfg.object_lock_days != null ? String(cfg.object_lock_days) : '');
      setEncryption(!!cfg.encryption);
      setRepEnabled(!!cfg.replication && cfg.replication.enabled !== false);
      setRepTarget(cfg.replication?.target_bucket ?? '');
      setRepPrefix(cfg.replication?.prefix ?? '');
      setRepDeleteSync(!!cfg.replication?.delete_sync);
      setHookUrl(cfg.notification?.url ?? '');
      setHookPrefix(cfg.notification?.prefix ?? '');
      setHookSuffix(cfg.notification?.suffix ?? '');
      setHookPut((cfg.notification?.events ?? ['put', 'delete']).includes('put'));
      setHookDelete((cfg.notification?.events ?? ['put', 'delete']).includes('delete'));
      setInvEnabled(!!cfg.inventory && cfg.inventory.enabled !== false);
      setInvTarget(cfg.inventory?.target_bucket ?? '');
      setInvPrefix(cfg.inventory?.prefix ?? '');
      setVersioning(v.status ?? 'disabled');
      setPolicyText(p.policy ? JSON.stringify(p.policy, null, 2) : '');
      setPolicyLoaded(true);
      setRules((l.rules ?? []).map((r) => ({
        prefix: r.prefix ?? '',
        expire: r.expire_days ? String(r.expire_days) : '',
        expireDate: r.expire_date ? String(r.expire_date).slice(0, 10) : '',
        abort: r.abort_multipart_days ? String(r.abort_multipart_days) : '',
        noncurrent: r.noncurrent_expire_days ? String(r.noncurrent_expire_days) : '',
        tagKey: r.tag_key ?? '',
        tagValue: r.tag_value ?? '',
      })));
    } catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  }, [bucket]);
  React.useEffect(() => { load(); }, [load ]);

  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key); setErr(''); setNotice('');
    try { setNotice(await fn()); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(''); }
  };

  const setVersioningTo = (status: 'enabled' | 'suspended') => run('versioning', async () => {
    await api(`${bucketPath(bucket)}/versioning`, { method: 'PUT', body: { status } });
    setVersioning(status);
    return status === 'enabled' ? '版本控制已启用' : '版本控制已暂停（历史版本保留）';
  });

  const savePolicy = () => {
    const text = policyText.trim();
    if (!text) {
      run('policy', async () => {
        await api(`${bucketPath(bucket)}/policy`, { method: 'DELETE' });
        return '桶策略已清空，桶恢复私有（仅所有者与管理员可访问）';
      });
      return;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(text); }
    catch (e) { setErr(`策略 JSON 格式错误：${(e as Error).message}`); setNotice(''); return; }
    run('policy', async () => {
      await api(`${bucketPath(bucket)}/policy`, { method: 'PUT', body: { policy: parsed } });
      return '桶策略已保存并立即生效';
    });
  };

  const saveLifecycle = (clear: boolean) => run('lifecycle', async () => {
    if (clear) {
      await api(`${bucketPath(bucket)}/lifecycle`, { method: 'DELETE' });
      setRules([]);
      return '生命周期规则已清空';
    }
    const payload = rules.map((r) => ({
      prefix: r.prefix.trim(),
      expire_days: numOr0(r.expire),
      expire_date: r.expireDate || null,
      abort_multipart_days: numOr0(r.abort),
      noncurrent_expire_days: numOr0(r.noncurrent),
      tag_key: r.tagKey.trim() || null,
      tag_value: r.tagKey.trim() ? r.tagValue : null,
    }));
    await api(`${bucketPath(bucket)}/lifecycle`, { method: 'PUT', body: { rules: payload } });
    return `生命周期规则已保存（${payload.length} 条），后台按周期执行`;
  });

  const saveConfig = (key: string, body: Record<string, unknown>, msg: string) =>
    run(key, async () => {
      const cfg = await api<BucketConfig>(`${bucketPath(bucket)}/config`, {
        method: 'PUT', body,
      });
      setConfig(cfg);
      return msg;
    });

  const saveQuota = () => {
    const gb = quotaGb.trim() === '' ? null : Number(quotaGb);
    const objs = quotaObjects.trim() === '' ? null : Number.parseInt(quotaObjects, 10);
    if ((gb != null && (!Number.isFinite(gb) || gb < 0))
      || (objs != null && (!Number.isFinite(objs) || objs < 0))) {
      setErr('配额须为非负数，留空表示不限');
      return;
    }
    saveConfig('quota', {
      quota_bytes: gb == null ? null : Math.round(gb * 1024 ** 3),
      quota_objects: objs,
    }, '配额已保存，超限写入将被拒绝');
  };

  const saveCors = () => {
    const text = corsText.trim();
    if (!text) {
      saveConfig('cors', { cors: null }, 'CORS 已清空');
      return;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(text); }
    catch (e) { setErr(`CORS JSON 格式错误：${(e as Error).message}`); return; }
    saveConfig('cors', { cors: parsed }, 'CORS 已保存并立即生效');
  };

  return (
    <div className="space-y-4">
      <Breadcrumb aria-label="目录路径">
        <BreadcrumbList className="text-[0.9375rem]">
          <BreadcrumbItem>
            <BreadcrumbLink href="#/buckets" className="flex min-h-11 items-center px-1 font-medium"
              onClick={(e) => { e.preventDefault(); go('#/buckets'); }}>存储桶</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbLink href={bucketHash(bucket)} className="flex min-h-11 max-w-[50vw] items-center truncate px-1 font-medium"
              onClick={(e) => { e.preventDefault(); go(bucketHash(bucket)); }}>{bucket}</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage className="flex min-h-11 items-center px-1 font-semibold">桶设置</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      <PageHead title="桶设置"
        desc={`桶「${bucket}」的版本控制、桶策略与生命周期规则，保存后立即生效（生命周期由后台周期任务执行）。`}
        actions={<>
          <Button variant="outline" onClick={() => go(bucketHash(bucket))}><Folder />打开对象浏览器</Button>
          <Button variant="outline" onClick={load} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />刷新
          </Button>
        </>} />
      {err && <ErrorBanner message={err} onRetry={load} />}
      {loading && versioning === null
        ? <SkeletonRows rows={5} />
        : (
          <Tabs value={activeTab}
            onValueChange={(v) => go(bucketSettingsHash(bucket, String(v)))}>
            <TabsList aria-label="桶设置分类">
              <TabsTrigger value="versioning"><History />版本控制</TabsTrigger>
              <TabsTrigger value="policy"><ShieldCheck />桶策略</TabsTrigger>
              <TabsTrigger value="lifecycle"><Clock />生命周期</TabsTrigger>
              <TabsTrigger value="advanced"><Settings />高级</TabsTrigger>
            </TabsList>

            <TabsContent value="versioning" className="pt-3">
              <Card>
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                    版本控制
                    {versioning && <VersioningBadge status={versioning} />}
                  </CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    启用后，每次覆盖或删除对象都会保留旧版本，可在对象浏览器的「版本历史」里下载、恢复或彻底删除某个版本。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <dl className="space-y-3 text-[0.9375rem] leading-relaxed">
                    <div className="flex gap-3">
                      <dt className="w-28 shrink-0 font-medium">未启用</dt>
                      <dd className="text-muted-foreground min-w-0 flex-1">覆盖直接替换、删除即消失，没有历史版本。启用后不能再回到此状态，只能暂停。</dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="w-28 shrink-0 font-medium">已启用</dt>
                      <dd className="text-muted-foreground min-w-0 flex-1">每次写入生成新版本；删除只产生删除标记，旧版本仍可恢复。</dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="w-28 shrink-0 font-medium">已暂停</dt>
                      <dd className="text-muted-foreground min-w-0 flex-1">
                        历史版本全部保留，但新写入不再生成新版本（覆盖当前版本），删除当前版本也不再产生新的删除标记。
                        适合临时停掉版本膨胀，之后可随时重新启用。
                      </dd>
                    </div>
                  </dl>
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={busy === 'versioning' || versioning === 'enabled'}
                      onClick={() => setVersioningTo('enabled')}>
                      {busy === 'versioning' && <Spinner />}
                      <History />{versioning === 'suspended' ? '重新启用版本控制' : '启用版本控制'}
                    </Button>
                    <Button variant="outline"
                      disabled={busy === 'versioning' || versioning !== 'enabled'}
                      onClick={() => setVersioningTo('suspended')}>
                      暂停版本控制
                    </Button>
                  </div>
                  {versioning === 'disabled' && (
                    <p className="text-muted-foreground text-sm leading-relaxed">
                      当前未启用：对象行不会显示「版本历史」入口，启用后即出现。
                    </p>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="policy" className="pt-3">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">桶策略（Bucket Policy）</CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    JSON 策略决定匿名与他人对本桶的访问。无策略 = 私有，仅所有者与管理员可访问。
                    Deny 优先于 Allow；Principal 可为 "*" 或用户名，Action 支持 s3:*，Resource 用
                    arn:aws:s3:::{bucket} 或 arn:aws:s3:::{bucket}/*。Statement 可带 Condition：
                    StringEquals/StringLike（aws:username）、IpAddress/NotIpAddress
                    （aws:SourceIp，CIDR 或单 IP）、Bool（aws:SecureTransport）；多条件 AND、同键多值 OR，
                    不支持的运算符/键保存时会被拒绝。限 IP 模板里的 203.0.113.0/24 请换成你自己的网段。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => setPolicyText(policyTemplate(bucket, 'public-read'))}>
                      <Eye />模板：公开读
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setPolicyText(policyTemplate(bucket, 'public-read-list'))}>
                      <Eye />模板：公开读 + 列桶
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setPolicyText(policyTemplate(bucket, 'public-read-ip'))}>
                      <Eye />模板：限 IP 公开读
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setPolicyText('')}>
                      <EyeOff />模板：私有（清空）
                    </Button>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="bucket-policy" className="text-sm font-medium">
                      策略 JSON{policyLoaded && !policyText.trim() ? '（当前无策略，桶为私有）' : ''}
                    </Label>
                    <Textarea id="bucket-policy" value={policyText} spellCheck={false}
                      onChange={(e) => setPolicyText(e.target.value)}
                      placeholder={'{\n  "Version": "2012-10-17",\n  "Statement": [ … ]\n}\n留空保存 = 清空策略（私有）'}
                      className="min-h-64 font-mono text-base leading-relaxed sm:text-sm" />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={busy === 'policy'} onClick={savePolicy}>
                      {busy === 'policy' && <Spinner />}保存策略
                    </Button>
                    <Button variant="outline" disabled={busy === 'policy' || !policyText.trim()}
                      onClick={() => {
                        try {
                          setPolicyText(JSON.stringify(JSON.parse(policyText), null, 2));
                          setErr(''); setNotice('JSON 格式正确，已格式化（尚未保存）');
                        } catch (e) {
                          setErr(`策略 JSON 格式错误：${(e as Error).message}`); setNotice('');
                        }
                      }}>
                      校验并格式化
                    </Button>
                  </div>
                  <p className="text-muted-foreground text-sm leading-relaxed">
                    公开读意味着任何人无需登录即可通过 S3 接口下载桶内对象（知道 key 即可）；公开列桶还会暴露全部 key 清单，请谨慎。
                  </p>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="lifecycle" className="pt-3">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">生命周期规则</CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    按前缀自动过期对象、中止未完成的分片上传、清理旧版本。天数填 0 或留空 = 不启用该项；前缀留空 = 全桶。
                    对象也可按日期过期：到达所选日期（UTC 00:00）后匹配对象被删除，与过期天数可并存、任一触发。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {rules.length === 0 && (
                    <p className="text-muted-foreground text-[0.9375rem] leading-relaxed">
                      当前没有生命周期规则，对象不会被自动删除。
                    </p>
                  )}
                  {rules.map((r, i) => (
                    <div key={i} className="bg-card space-y-3 rounded-lg border px-3.5 py-3.5">
                      <div className="flex items-center gap-2">
                        <p className="flex-1 text-[0.9375rem] font-medium">规则 {i + 1}</p>
                        <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="text-destructive"
                          aria-label={`删除规则 ${i + 1}`}
                          onClick={() => setRules((x) => x.filter((_, j) => j !== i))}><Trash2 /></Button>} /><TooltipContent>删除这条规则</TooltipContent></Tooltip>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-2 sm:col-span-2">
                          <Label htmlFor={`rule-${i}-prefix`} className="text-sm font-medium">前缀（空 = 全桶）</Label>
                          <Input id={`rule-${i}-prefix`} value={r.prefix} autoComplete="off" spellCheck={false}
                            placeholder="如：logs/ 或 tmp/"
                            onChange={(e) => setRules((x) => x.map((y, j) => (j === i ? { ...y, prefix: e.target.value } : y)))} />
                        </div>
                        {([
                          ['expire', '对象过期天数', '到期后删除当前版本'],
                          ['abort', '分片中止天数', '未完成的分片上传超时中止'],
                          ['noncurrent', '旧版本过期天数', '非最新版本保留天数'],
                        ] as const).map(([field, label, hint]) => (
                          <div key={field} className="space-y-2">
                            <Label htmlFor={`rule-${i}-${field}`} className="text-sm font-medium">{label}</Label>
                            <Input id={`rule-${i}-${field}`} type="number" min={0} inputMode="numeric"
                              value={r[field]} placeholder="0 / 空 = 不启用"
                              onChange={(e) => setRules((x) => x.map((y, j) => (j === i ? { ...y, [field]: e.target.value } : y)))} />
                            <p className="text-muted-foreground text-sm">{hint}</p>
                          </div>
                        ))}
                        <div className="space-y-2">
                          <Label htmlFor={`rule-${i}-tag-key`} className="text-sm font-medium">标签过滤键（可空）</Label>
                          <Input id={`rule-${i}-tag-key`} value={r.tagKey} autoComplete="off" spellCheck={false}
                            placeholder="如：env"
                            onChange={(e) => setRules((x) => x.map((y, j) => (j === i ? { ...y, tagKey: e.target.value } : y)))} />
                          <p className="text-muted-foreground text-sm">填了则只过期带该标签的对象</p>
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor={`rule-${i}-tag-value`} className="text-sm font-medium">标签过滤值</Label>
                          <Input id={`rule-${i}-tag-value`} value={r.tagValue} autoComplete="off" spellCheck={false}
                            placeholder="如：temp"
                            onChange={(e) => setRules((x) => x.map((y, j) => (j === i ? { ...y, tagValue: e.target.value } : y)))} />
                          <p className="text-muted-foreground text-sm">与标签键同时匹配才过期</p>
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor={`rule-${i}-expire-date`} className="text-sm font-medium">对象过期日期（可空）</Label>
                          <Input id={`rule-${i}-expire-date`} type="date"
                            value={r.expireDate}
                            onChange={(e) => setRules((x) => x.map((y, j) => (j === i ? { ...y, expireDate: e.target.value } : y)))} />
                          <p className="text-muted-foreground text-sm">到达该日期（UTC 00:00）后删除，与过期天数任一触发；清空 = 不启用</p>
                        </div>
                      </div>
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => setRules((x) => [...x, emptyRule()])}>
                      <Plus />添加规则
                    </Button>
                    <Button disabled={busy === 'lifecycle'} onClick={() => saveLifecycle(false)}>
                      {busy === 'lifecycle' && <Spinner />}保存规则
                    </Button>
                    <Button variant="outline" className="text-destructive"
                      disabled={busy === 'lifecycle'} onClick={() => saveLifecycle(true)}>
                      清空全部规则
                    </Button>
                  </div>
                  <p className="text-muted-foreground text-sm leading-relaxed">
                    过期删除在启用版本控制的桶里产生删除标记，旧版本按「旧版本过期天数」另行清理；保存后由后台周期任务执行，不是立即删除。
                  </p>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="advanced" className="space-y-4 pt-3">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">桶配额</CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    当前用量 {config ? `${fmtSize(config.used_bytes)} · ${fmtNum(config.used_objects)} 个对象` : '—'}。
                    留空 = 不限；超限的新写入会被拒绝（覆盖同名对象按新大小计算）。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="quota-gb" className="text-sm font-medium">容量配额（GB）</Label>
                      <Input id="quota-gb" type="number" min={0} step="any" value={quotaGb}
                        placeholder="空 = 不限" onChange={(e) => setQuotaGb(e.target.value)} />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="quota-objects" className="text-sm font-medium">对象数配额</Label>
                      <Input id="quota-objects" type="number" min={0} value={quotaObjects}
                        placeholder="空 = 不限" onChange={(e) => setQuotaObjects(e.target.value)} />
                    </div>
                  </div>
                  <Button disabled={busy === 'quota'} onClick={saveQuota}>
                    {busy === 'quota' && <Spinner />}保存配额
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base"><Globe className="size-4.5" />CORS 跨域</CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    规则 JSON 数组：allowed_origins / allowed_methods 必填，可选 allowed_headers、
                    expose_headers、max_age_secs。预检 OPTIONS 与实际响应头都会生效；留空保存 = 清空。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => setCorsText(JSON.stringify([{
                      allowed_origins: ['*'], allowed_methods: ['GET', 'PUT', 'POST', 'DELETE', 'HEAD'],
                      allowed_headers: ['*'], expose_headers: ['ETag'], max_age_secs: 3600,
                    }], null, 2))}>模板：允许全部来源</Button>
                    <Button variant="outline" size="sm" onClick={() => setCorsText('')}>清空</Button>
                  </div>
                  <Textarea id="bucket-cors" value={corsText} spellCheck={false} aria-label="CORS 规则 JSON"
                    onChange={(e) => setCorsText(e.target.value)}
                    placeholder={'[{ "allowed_origins": ["https://example.com"], "allowed_methods": ["GET"] }]'}
                    className="min-h-40 font-mono text-base leading-relaxed sm:text-sm" />
                  <Button disabled={busy === 'cors'} onClick={saveCors}>
                    {busy === 'cors' && <Spinner />}保存 CORS
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base"><Globe className="size-4.5" />静态网站托管</CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    启用后可通过 <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs">/website/{bucket}/</code>
                    公开访问（无需登录），目录自动打开索引文档，找不到时返回错误文档。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <Label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem] font-medium">
                    <Switch checked={siteEnabled} onCheckedChange={setSiteEnabled} aria-label="启用静态网站" />
                    启用静态网站
                  </Label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="site-index" className="text-sm font-medium">索引文档</Label>
                      <Input id="site-index" value={siteIndex} autoComplete="off" spellCheck={false}
                        onChange={(e) => setSiteIndex(e.target.value)} />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="site-error" className="text-sm font-medium">错误文档（可空）</Label>
                      <Input id="site-error" value={siteError} autoComplete="off" spellCheck={false}
                        placeholder="如：404.html" onChange={(e) => setSiteError(e.target.value)} />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={busy === 'website'} onClick={() => saveConfig('website', {
                      website: siteEnabled
                        ? { enabled: true, index: siteIndex.trim() || 'index.html', error: siteError.trim() }
                        : null,
                    }, siteEnabled ? '静态网站已启用' : '静态网站已停用')}>
                      {busy === 'website' && <Spinner />}保存网站设置
                    </Button>
                    {siteEnabled && (
                      <Button variant="outline" onClick={() => window.open(`/website/${bucket}/`, '_blank')}>
                        <Globe />打开网站
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base"><Lock className="size-4.5" />对象锁与加密</CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    对象锁：新写入对象默认保留 N 天，保留期内禁止删除/覆盖（治理模式，保留期只能延长）。
                    桶加密（SSE AES-256-GCM）：启用后新写入的 blob 加密落盘、读取透明解密，旧对象不受影响；
                    密钥保存在服务端数据库中，请勿丢失数据库。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="space-y-2">
                    <Label htmlFor="lock-days" className="text-sm font-medium">默认保留天数（空/0 = 不启用）</Label>
                    <Input id="lock-days" type="number" min={0} value={lockDays} className="max-w-48"
                      placeholder="如：30" onChange={(e) => setLockDays(e.target.value)} />
                  </div>
                  <Label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem] font-medium">
                    <Switch checked={encryption} onCheckedChange={setEncryption} aria-label="启用桶加密" />
                    启用桶加密（SSE）
                  </Label>
                  <Button disabled={busy === 'lock'} onClick={() => saveConfig('lock', {
                    object_lock_days: lockDays.trim() === '' ? null : Number.parseInt(lockDays, 10),
                    encryption,
                  }, '对象锁与加密设置已保存')}>
                    {busy === 'lock' && <Spinner />}保存
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base"><CopyCheck className="size-4.5" />复制（Replication）</CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    新对象写入后异步复制到目标桶同名 key（可按前缀过滤）；历史对象不回填。
                    打开「同步删除」后，本桶删除也会删掉目标桶的副本。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <Label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem] font-medium">
                    <Switch checked={repEnabled} onCheckedChange={setRepEnabled} aria-label="启用复制" />
                    启用复制
                  </Label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FormSelect id="rep-target" label="目标桶" value={repTarget}
                      onChange={setRepTarget}
                      options={[
                        { value: '', label: '请选择目标桶' },
                        ...allBuckets.filter((b) => b.name !== bucket)
                          .map((b) => ({ value: b.name, label: b.name })),
                      ]} />
                    <div className="space-y-2">
                      <Label htmlFor="rep-prefix" className="text-sm font-medium">前缀过滤（可空）</Label>
                      <Input id="rep-prefix" value={repPrefix} autoComplete="off" spellCheck={false}
                        placeholder="空 = 全部对象" onChange={(e) => setRepPrefix(e.target.value)} />
                    </div>
                  </div>
                  <Label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem] font-medium">
                    <Switch checked={repDeleteSync} onCheckedChange={setRepDeleteSync}
                      aria-label="复制同步删除" />
                    同步删除（delete_sync）
                    <span className="text-muted-foreground text-sm font-normal">
                      本桶删对象时一并删除目标桶副本
                    </span>
                  </Label>
                  <Button disabled={busy === 'replication' || (repEnabled && !repTarget)}
                    onClick={() => saveConfig('replication', {
                      replication: repEnabled
                        ? {
                          enabled: true, target_bucket: repTarget,
                          prefix: repPrefix.trim(), delete_sync: repDeleteSync,
                        }
                        : null,
                    }, repEnabled ? '复制规则已保存' : '复制已停用')}>
                    {busy === 'replication' && <Spinner />}保存复制规则
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base"><Bell className="size-4.5" />事件通知（Webhook）</CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    对象写入/删除后向该 URL POST JSON（event/bucket/key/size/etag/time），失败只记日志、不阻塞操作。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="space-y-2">
                    <Label htmlFor="hook-url" className="text-sm font-medium">Webhook URL（空 = 停用）</Label>
                    <Input id="hook-url" value={hookUrl} autoComplete="off" spellCheck={false}
                      placeholder="https://example.com/hook" onChange={(e) => setHookUrl(e.target.value)} />
                  </div>
                  <div className="flex flex-wrap gap-4">
                    <Label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[0.9375rem]">
                      <Switch checked={hookPut} onCheckedChange={setHookPut} aria-label="通知写入事件" />写入（put）
                    </Label>
                    <Label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[0.9375rem]">
                      <Switch checked={hookDelete} onCheckedChange={setHookDelete} aria-label="通知删除事件" />删除（delete）
                    </Label>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="hook-prefix" className="text-sm font-medium">key 前缀过滤（可空）</Label>
                      <Input id="hook-prefix" value={hookPrefix} autoComplete="off" spellCheck={false}
                        placeholder="如：photos/（空 = 全部）"
                        onChange={(e) => setHookPrefix(e.target.value)} />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="hook-suffix" className="text-sm font-medium">key 后缀过滤（可空）</Label>
                      <Input id="hook-suffix" value={hookSuffix} autoComplete="off" spellCheck={false}
                        placeholder="如：.jpg（空 = 全部）"
                        onChange={(e) => setHookSuffix(e.target.value)} />
                    </div>
                  </div>
                  <Button disabled={busy === 'notification'} onClick={() => saveConfig('notification', {
                    notification: hookUrl.trim()
                      ? {
                        url: hookUrl.trim(),
                        events: [...(hookPut ? ['put'] : []), ...(hookDelete ? ['delete'] : [])],
                        prefix: hookPrefix.trim(),
                        suffix: hookSuffix.trim(),
                      }
                      : null,
                  }, hookUrl.trim() ? 'Webhook 已保存' : 'Webhook 已停用')}>
                    {busy === 'notification' && <Spinner />}保存 Webhook
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base"><ScrollText className="size-4.5" />清单（Inventory）</CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    定期把本桶全部对象的清单（key、大小、ETag、存储类型等）生成为 CSV
                    写入目标桶，供审计、盘点与离线分析。启用后按服务端周期自动生成，也可手动立即生成一次。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <Label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem] font-medium">
                    <Switch checked={invEnabled} onCheckedChange={setInvEnabled}
                      aria-label="启用 Inventory 清单" />
                    启用 Inventory 清单
                  </Label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FormSelect id="inv-target" label="目标桶" value={invTarget}
                      onChange={setInvTarget}
                      options={[
                        { value: '', label: '请选择目标桶' },
                        ...allBuckets.map((b) => ({ value: b.name, label: b.name })),
                      ]} />
                    <div className="space-y-2">
                      <Label htmlFor="inv-prefix" className="text-sm font-medium">清单文件前缀（可空）</Label>
                      <Input id="inv-prefix" value={invPrefix} autoComplete="off" spellCheck={false}
                        placeholder="如：inventory/（空 = 目标桶根目录）"
                        onChange={(e) => setInvPrefix(e.target.value)} />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={busy === 'inventory' || (invEnabled && !invTarget)}
                      onClick={() => saveConfig('inventory', {
                        inventory: invEnabled
                          ? { enabled: true, target_bucket: invTarget, prefix: invPrefix.trim() }
                          : null,
                      }, invEnabled ? 'Inventory 配置已保存' : 'Inventory 已停用')}>
                      {busy === 'inventory' && <Spinner />}
                      保存 Inventory 配置
                    </Button>
                    <Button variant="outline" disabled={busy === 'inventory-run'}
                      onClick={() => run('inventory-run', async () => {
                        const r = await api<Record<string, unknown>>(
                          `${bucketPath(bucket)}/inventory/run`, { method: 'POST' });
                        const key = typeof r?.key === 'string' ? r.key : '';
                        const count = typeof r?.objects === 'number' ? r.objects
                          : typeof r?.count === 'number' ? r.count : null;
                        return `清单已生成${key ? `：${key}` : ''}`
                          + `${count != null ? `（${fmtNum(count)} 个对象）` : ''}，请到目标桶查看`;
                      })}>
                      {busy === 'inventory-run'
                        ? <Spinner /> : <Play />}
                      立即生成清单
                    </Button>
                  </div>
                  <p className="text-muted-foreground text-sm leading-relaxed">
                    手动生成使用已保存的配置，请先保存再点「立即生成清单」；目标桶可以是本桶本身，
                    但清单文件也会被下一次清单收录，建议用独立的清单桶。
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base"><Archive className="size-4.5" />备份</CardTitle>
                  <CardDescription className="text-[0.9375rem] leading-relaxed">
                    把桶内全部当前对象打包成 zip 下载（条目名为对象 key）。
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Button variant="outline" onClick={() =>
                    bucketBackupZip(bucket).catch((e) => setErr((e as Error).message))}>
                    <Archive />下载整桶备份 zip
                  </Button>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        )}
    </div>
  );
}

// ---------- audit log (admin) ----------

const AUDIT_PAGE_SIZE = 50;

function AuditPage() {
  const [items, setItems] = React.useState<AuditItem[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [offset, setOffset] = React.useState(0);
  const [action, setAction] = React.useState('');
  const [err, setErr] = React.useState('');
  const [exporting, setExporting] = React.useState(false);

  const load = React.useCallback(async () => {
    setErr('');
    try {
      const q = new URLSearchParams({ limit: String(AUDIT_PAGE_SIZE), offset: String(offset) });
      if (action.trim()) q.set('action', action.trim());
      const r = await api<{ total: number; items: AuditItem[] }>(`/api/admin/audit?${q}`);
      setItems(r.items); setTotal(r.total);
    } catch (e) { setErr((e as Error).message); setItems([]); }
  }, [offset, action]);
  React.useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-semibold tracking-tight">审计日志</h2>
        <span className="hidden flex-1 sm:block" />
        <Input aria-label="按动作过滤" placeholder="动作过滤，如 login / object_put" value={action}
          className="w-full min-w-0 flex-1 sm:w-64 sm:flex-none" autoComplete="off" spellCheck={false}
          onChange={(e) => { setAction(e.target.value); setOffset(0); }} />
        <Button variant="outline" disabled={exporting} onClick={async () => {
          setExporting(true); setErr('');
          try { await auditExportCsv(); }
          catch (e) { setErr((e as Error).message); }
          finally { setExporting(false); }
        }}>
          {exporting ? <Spinner /> : <Download />}
          导出 CSV
        </Button>
      </div>
      {err && <ErrorBanner message={err} onRetry={load} />}
      {items === null && <SkeletonRows rows={6} />}
      {items !== null && items.length === 0 && !err && (
        <EmptyState icon={<ScrollText className="size-6" />} title="暂无审计记录"
          desc="登录、桶与对象增删、用户与密钥操作都会记录在这里。" />
      )}
      {items !== null && items.length > 0 && (
        <Card className="overflow-hidden p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">时间</TableHead>
                  <TableHead className="hidden md:table-cell">操作者</TableHead>
                  <TableHead>动作</TableHead>
                  <TableHead className="hidden lg:table-cell">目标</TableHead>
                  <TableHead className="hidden lg:table-cell">IP</TableHead>
                  <TableHead className="hidden pr-4 lg:table-cell">详情</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((it) => (
                  <TableRow key={it.id}>
                    <TableCell className="text-muted-foreground pl-4 whitespace-nowrap tabular-nums">
                      {fmtDate(it.created_at)}
                    </TableCell>
                    <TableCell className="hidden max-w-44 truncate font-medium md:table-cell">{it.actor}</TableCell>
                    <TableCell className="pr-4 font-mono text-sm lg:pr-2">
                      <span className="block whitespace-nowrap">{it.action}</span>
                      <span className="text-muted-foreground block max-w-[44vw] truncate font-sans text-sm md:hidden">
                        {it.actor} · {it.target}
                      </span>
                    </TableCell>
                    <TableCell className="hidden max-w-72 truncate font-mono text-sm lg:table-cell">{it.target}</TableCell>
                    <TableCell className="text-muted-foreground hidden whitespace-nowrap tabular-nums lg:table-cell">{it.ip}</TableCell>
                    <TableCell className="text-muted-foreground hidden max-w-72 truncate pr-4 text-sm lg:table-cell">{it.detail}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Card>
      )}
      {total > AUDIT_PAGE_SIZE && (
        <div className="flex items-center justify-center gap-3">
          <Button variant="outline" size="sm" disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - AUDIT_PAGE_SIZE))}>上一页</Button>
          <span className="text-muted-foreground text-sm tabular-nums">
            {offset + 1}–{Math.min(total, offset + AUDIT_PAGE_SIZE)} / {fmtNum(total)}
          </span>
          <Button variant="outline" size="sm" disabled={offset + AUDIT_PAGE_SIZE >= total}
            onClick={() => setOffset(offset + AUDIT_PAGE_SIZE)}>下一页</Button>
        </div>
      )}
    </div>
  );
}

// ---------- API docs: REST rendered from /api/openapi.json + S3 guide ----------

type JsonObj = Record<string, unknown>;
const asObj = (v: unknown): JsonObj =>
  (v && typeof v === 'object' && !Array.isArray(v) ? v as JsonObj : {});
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asStr = (v: unknown): string => (typeof v === 'string' ? v : '');

function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        {label && <p className="min-w-0 flex-1 truncate text-sm font-medium">{label}</p>}
        <span className={label ? '' : 'ml-auto'}><CopyBtn text={code} label="复制代码" /></span>
      </div>
      <ScrollArea className="bg-muted max-h-80 rounded-md border">
        <pre className="px-3.5 py-3 font-mono text-sm leading-relaxed break-all whitespace-pre-wrap sm:break-normal sm:whitespace-pre">
          {code}
        </pre>
      </ScrollArea>
    </div>
  );
}

interface DocOperation {
  method: string; path: string; group: string;
  summary: string; description: string;
  parameters: JsonObj[]; requestBody: JsonObj; responses: JsonObj; security: boolean;
}

function parseOpenApi(spec: JsonObj): DocOperation[] {
  const ops: DocOperation[] = [];
  const paths = asObj(spec.paths);
  for (const [path, itemRaw] of Object.entries(paths)) {
    const item = asObj(itemRaw);
    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
      const op = asObj(item[method]);
      if (Object.keys(op).length === 0) continue;
      const tags = asArr(op.tags).map(asStr).filter(Boolean);
      const seg = path.replace(/^\/api\//, '').split('/')[0];
      ops.push({
        method: method.toUpperCase(), path,
        group: tags[0] ?? (seg || '其他'),
        summary: asStr(op.summary) || asStr(op.operationId),
        description: asStr(op.description),
        parameters: [...asArr(item.parameters), ...asArr(op.parameters)].map(asObj),
        requestBody: asObj(op.requestBody),
        responses: asObj(op.responses),
        security: op.security === undefined
          ? asArr(spec.security).length > 0 || !path.includes('/auth/login')
          : asArr(op.security).length > 0,
      });
    }
  }
  return ops;
}

/** Resolve a local $ref one level for display; otherwise return as-is. */
function deref(spec: JsonObj, v: unknown): unknown {
  const o = asObj(v);
  const ref = asStr(o.$ref);
  if (!ref.startsWith('#/')) return v;
  let cur: unknown = spec;
  for (const part of ref.slice(2).split('/')) {
    cur = asObj(cur)[part.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  return cur ?? v;
}

function schemaText(spec: JsonObj, schema: unknown): string {
  const resolved = deref(spec, schema);
  const o = asObj(resolved);
  // Inline property $refs one level so the shape is readable without chasing.
  const props = asObj(o.properties);
  if (Object.keys(props).length > 0) {
    const out: JsonObj = { ...o, properties: {} };
    for (const [k, val] of Object.entries(props)) {
      (out.properties as JsonObj)[k] = deref(spec, val);
    }
    return JSON.stringify(out, null, 2);
  }
  return JSON.stringify(resolved, null, 2);
}

function bodyExample(spec: JsonObj, holder: JsonObj): { label: string; code: string } | null {
  const content = asObj(holder.content);
  const json = asObj(content['application/json'] ?? Object.values(content)[0]);
  if (json.example !== undefined) {
    return { label: '示例', code: JSON.stringify(json.example, null, 2) };
  }
  const examples = asObj(json.examples);
  const first = asObj(Object.values(examples)[0]);
  if (first.value !== undefined) {
    return { label: '示例', code: JSON.stringify(first.value, null, 2) };
  }
  if (json.schema !== undefined) {
    return { label: '结构（schema）', code: schemaText(spec, json.schema) };
  }
  if (holder.schema !== undefined) {
    return { label: '结构（schema）', code: schemaText(spec, holder.schema) };
  }
  return null;
}

/** Static fallback (from CONTRACT.md) if /api/openapi.json is unavailable. */
const FALLBACK_ENDPOINTS: [string, string, string][] = [
  ['POST', '/api/auth/login', '登录，返回 {token,user:{id,username,role}}'],
  ['GET', '/api/auth/me', '当前用户 {id,username,role}'],
  ['POST', '/api/auth/logout', '退出登录'],
  ['POST', '/api/auth/change-password', '改密 {old_password,new_password}'],
  ['GET', '/api/stats', '统计 {buckets,objects,total_bytes,access_keys}（普通用户只算自己的）'],
  ['GET', '/api/users', '用户列表（仅 admin）'],
  ['POST', '/api/users', '新建用户 {username,password,role}（仅 admin）'],
  ['PATCH', '/api/users/{id}', '改角色/启停 {role?,disabled?}（仅 admin）'],
  ['POST', '/api/users/{id}/reset-password', '重置密码 {new_password?} -> {password}（仅 admin）'],
  ['DELETE', '/api/users/{id}', '删除用户，拥有桶时 409（仅 admin）'],
  ['GET', '/api/buckets', '桶列表（含 owner、versioning）'],
  ['POST', '/api/buckets', '建桶 {name}'],
  ['DELETE', '/api/buckets/{name}', '删桶（非空拒绝）'],
  ['GET', '/api/buckets/{name}/objects?prefix=&search=', '列对象与下一层文件夹'],
  ['POST', '/api/buckets/{name}/folders', '建文件夹 {prefix}'],
  ['DELETE', '/api/buckets/{name}/folder?prefix=', '递归删文件夹 -> {deleted}'],
  ['POST', '/api/buckets/{name}/folder/rename', '文件夹重命名 {from,to} -> {moved}'],
  ['GET', '/api/buckets/{name}/object?key=', '对象详情'],
  ['GET', '/api/buckets/{name}/download?key=&version_id=', '下载对象（version_id 可选）'],
  ['POST', '/api/buckets/{name}/upload?key=', '上传（multipart file 或 raw body）'],
  ['DELETE', '/api/buckets/{name}/object?key=', '删除对象'],
  ['POST', '/api/buckets/{name}/move', '移动/重命名 {from,to}'],
  ['POST', '/api/buckets/{name}/copy', '复制 {from,to}'],
  ['POST', '/api/buckets/{name}/multipart/init', '分片初始化 {key,content_type}'],
  ['PUT', '/api/buckets/{name}/multipart/{upload_id}/parts/{n}', '上传分片（raw body）'],
  ['GET', '/api/buckets/{name}/multipart/{upload_id}/parts', '列已上传分片'],
  ['POST', '/api/buckets/{name}/multipart/{upload_id}/complete', '完成分片合并'],
  ['DELETE', '/api/buckets/{name}/multipart/{upload_id}', '中止分片上传'],
  ['GET', '/api/buckets/{name}/versioning', '版本控制状态 {status}'],
  ['PUT', '/api/buckets/{name}/versioning', '设版本控制 {status: enabled|suspended}'],
  ['GET', '/api/buckets/{name}/versions?key=', '对象版本列表'],
  ['POST', '/api/buckets/{name}/versions/restore', '恢复版本 {key,version_id}'],
  ['DELETE', '/api/buckets/{name}/versions?key=&version_id=', '彻底删除某版本'],
  ['GET', '/api/buckets/{name}/policy', '桶策略 {policy: object|null}'],
  ['PUT', '/api/buckets/{name}/policy', '设桶策略 {policy}（JSON 非法 400）'],
  ['DELETE', '/api/buckets/{name}/policy', '清空桶策略'],
  ['GET', '/api/buckets/{name}/lifecycle', '生命周期规则 {rules:[…]}'],
  ['PUT', '/api/buckets/{name}/lifecycle', '设生命周期规则 {rules}'],
  ['DELETE', '/api/buckets/{name}/lifecycle', '清空生命周期规则'],
  ['GET', '/api/access-keys', 'Access Key 列表（含 permission、buckets、owner）'],
  ['POST', '/api/access-keys', '建 Key {description,permission,buckets?}，secret 只显示一次'],
  ['DELETE', '/api/access-keys/{id}', '删除 Access Key'],
  ['POST', '/api/admin/lifecycle/run', '手动触发一轮生命周期（仅 admin）'],
  ['GET', '/api/openapi.json', '本页数据源：OpenAPI 描述（登录后可取）'],
];

const S3_OPERATIONS: [string, string][] = [
  ['ListBuckets', 'GET / 列出当前 Key 可见的桶'],
  ['CreateBucket / DeleteBucket / HeadBucket', 'PUT / DELETE / HEAD /{bucket}'],
  ['ListObjectsV2', 'GET /{bucket}?list-type=2'],
  ['PutObject / GetObject / HeadObject / DeleteObject', 'PUT / GET / HEAD / DELETE /{bucket}/{key}'],
  ['DeleteObjects', 'POST /{bucket}?delete 批量删除'],
  ['CopyObject', 'PUT + x-amz-copy-source 头'],
  ['Multipart Upload', 'POST ?uploads / PUT ?partNumber&uploadId / POST ?uploadId 完成 / DELETE ?uploadId 中止 / GET ?uploadId 列分片'],
  ['Presigned URL', 'query 签名的 GET/PUT 临时链接'],
  ['版本控制', 'PUT/GET /{bucket}?versioning；GET ?versions 列版本；GET/HEAD/DELETE ?versionId= 指定版本；删除当前版本返回 x-amz-delete-marker'],
  ['桶策略', 'PUT/GET/DELETE /{bucket}?policy；无策略 GET 返回 404 NoSuchBucketPolicy；匿名请求按策略评估'],
  ['生命周期', 'PUT/GET/DELETE /{bucket}?lifecycle；无规则 GET 返回 404 NoSuchLifecycleConfiguration'],
  ['Key 权限与归属', 'readonly Key 写入 403；指定桶外的桶 403；非 owner 且非 admin 访问他人桶 403（除非策略允许）'],
];


interface FieldRow { name: string; where: string; type: string; required: string; desc: string }

function typeLabel(spec: JsonObj, schemaRaw: unknown): string {
  const schema = asObj(deref(spec, schemaRaw));
  if (asStr(schema.format) === 'binary') return 'binary（文件）';
  const t = schema.type;
  if (Array.isArray(t)) return t.map(String).join(' | ');
  if (t === 'array') return `array<${typeLabel(spec, schema.items)}>`;
  if (t === 'object') return 'object';
  return asStr(t) || 'any';
}

/** Flatten a JSON schema into table rows (nested objects/arrays use dot paths). */
function flattenFields(spec: JsonObj, schemaRaw: unknown, where: string, prefix = '', requiredSet?: Set<string>): FieldRow[] {
  const schema = asObj(deref(spec, schemaRaw));
  const props = asObj(schema.properties);
  const rows: FieldRow[] = [];
  if (Object.keys(props).length > 0) {
    const req = new Set(asArr(schema.required).map(asStr));
    for (const [name, propRaw] of Object.entries(props)) {
      const prop = asObj(deref(spec, propRaw));
      const full = prefix ? `${prefix}.${name}` : name;
      rows.push({
        name: full, where, type: typeLabel(spec, prop),
        required: requiredSet ? (requiredSet.has(name) ? '是' : '否') : (req.has(name) ? '是' : '否'),
        desc: asStr(prop.description) || '—',
      });
      if (asObj(prop.properties) && Object.keys(asObj(prop.properties)).length > 0) {
        rows.push(...flattenFields(spec, prop, where, full));
      }
      const items = asObj(deref(spec, prop.items));
      if (prop.type === 'array' && Object.keys(asObj(items.properties)).length > 0) {
        rows.push(...flattenFields(spec, items, where, `${full}[]`));
      }
    }
    return rows;
  }
  if (schema.type === 'array') {
    const items = asObj(deref(spec, schema.items));
    rows.push({ name: prefix || 'data', where, type: typeLabel(spec, schema), required: '—', desc: asStr(schema.description) || '—' });
    if (Object.keys(asObj(items.properties)).length > 0) {
      rows.push(...flattenFields(spec, items, where, `${prefix || 'data'}[]`));
    }
    return rows;
  }
  if (prefix) {
    rows.push({ name: prefix, where, type: typeLabel(spec, schema), required: '—', desc: asStr(schema.description) || '—' });
  }
  return rows;
}

function FieldTable({ title, rows, emptyText }: { title: string; rows: FieldRow[]; emptyText: string }) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-semibold">{title}</p>
      {rows.length === 0
        ? <p className="text-muted-foreground text-sm">{emptyText}</p>
        : (
          <div className="overflow-hidden rounded-md border">
            <Table className="min-w-[620px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-3">字段名</TableHead>
                  <TableHead>位置</TableHead>
                  <TableHead>类型</TableHead>
                  <TableHead>必填</TableHead>
                  <TableHead className="pr-3">中文说明</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r, i) => (
                  <TableRow key={`${r.where}-${r.name}-${i}`}>
                    <TableCell className="pl-3 font-mono text-sm whitespace-nowrap">{r.name}</TableCell>
                    <TableCell className="whitespace-nowrap">{r.where}</TableCell>
                    <TableCell className="font-mono text-sm whitespace-nowrap">{r.type}</TableCell>
                    <TableCell className="whitespace-nowrap">{r.required}</TableCell>
                    <TableCell className="min-w-48 pr-3 whitespace-normal">{r.desc}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
    </div>
  );
}

function DocsPage() {
  const [spec, setSpec] = React.useState<JsonObj | null>(null);
  const [specErr, setSpecErr] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [query, setQuery] = React.useState('');
  const [openGroups, setOpenGroups] = React.useState<Record<string, boolean>>({});
  const [openOps, setOpenOps] = React.useState<Record<string, boolean>>({});
  const endpoint = window.location.origin;

  const load = React.useCallback(async () => {
    setLoading(true); setSpecErr('');
    try {
      const token = getToken();
      const resp = await fetch('/api/openapi.json', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(asStr(asObj(data).message) || `请求失败 HTTP ${resp.status}`);
      }
      // Accept a raw OpenAPI document or the {code,message,data} envelope.
      const doc = asObj(asObj(data).paths ? data : asObj(data).data);
      if (!doc.paths) throw new Error('openapi.json 格式不正确（缺少 paths）');
      setSpec(doc);
    } catch (e) {
      setSpec(null);
      setSpecErr((e as Error).message);
    } finally { setLoading(false); }
  }, []);
  React.useEffect(() => { load(); }, [load ]);

  const ops = React.useMemo(() => (spec ? parseOpenApi(spec) : []), [spec]);
  const q = query.trim().toLowerCase();
  const match = (text: string) => !q || text.toLowerCase().includes(q);
  const groups = React.useMemo(() => {
    const map = new Map<string, DocOperation[]>();
    for (const op of ops) {
      if (!match(`${op.method} ${op.path} ${op.summary} ${op.description} ${op.group}`)) continue;
      map.set(op.group, [...(map.get(op.group) ?? []), op]);
    }
    return [...map.entries()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ops, q]);
  const fallback = FALLBACK_ENDPOINTS.filter(([m, p, d]) => match(`${m} ${p} ${d}`));

  const boto3 = [
    'import boto3',
    '',
    's3 = boto3.client(',
    '    "s3",',
    `    endpoint_url="${endpoint}",`,
    '    aws_access_key_id="你的 Access Key",',
    '    aws_secret_access_key="你的 Secret Key",',
    '    region_name="us-east-1",',
    ')',
    '',
    'print([b["Name"] for b in s3.list_buckets()["Buckets"]])',
    's3.upload_file("local.txt", "my-bucket", "dir/local.txt")',
    's3.download_file("my-bucket", "dir/local.txt", "local.txt")',
    '# 版本：s3.list_object_versions(Bucket="my-bucket")',
    '# 策略：s3.put_bucket_policy(Bucket="my-bucket", Policy="{...}")',
  ].join('\n');
  const awsCli = [
    '# 先配置密钥：aws configure（填 Access Key / Secret Key，region 任意如 us-east-1）',
    `aws s3 --endpoint-url ${endpoint} ls`,
    `aws s3 --endpoint-url ${endpoint} cp ./local.txt s3://my-bucket/dir/local.txt`,
    `aws s3 --endpoint-url ${endpoint} cp s3://my-bucket/dir/local.txt ./local.txt`,
    `aws s3api --endpoint-url ${endpoint} list-object-versions --bucket my-bucket`,
  ].join('\n');

  return (
    <div className="space-y-5">
      <PageHead title="接口文档"
        desc="自有 REST 接口基于服务端 /api/openapi.json 实时渲染，与实现同步；下方还有 S3 兼容接口的对接说明。"
        actions={<Button variant="outline" onClick={load} disabled={loading}>
          <RefreshCw className={loading ? 'animate-spin' : ''} />刷新
        </Button>} />

      <div className="relative w-full sm:max-w-md">
        <Search className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" />
        <Input className="pl-9" placeholder="搜索接口：路径、方法或关键词…" value={query}
          onChange={(e) => setQuery(e.target.value)} aria-label="搜索接口" />
      </div>

      <section aria-label="REST 接口" className="space-y-3">
        <h3 className="text-base font-semibold">REST 接口（/api/*）</h3>
        <p className="text-muted-foreground text-sm leading-relaxed">
          统一返回 {'{code, message, data}'}，code=0 成功，message 为错误说明。鉴权：
          除登录外均需请求头 <span className="font-mono">Authorization: Bearer &lt;token&gt;</span>
          （token 由 POST /api/auth/login 返回）。标注「仅 admin」的接口普通用户调用返回 403。
        </p>
        {loading
          ? <SkeletonRows rows={5} />
          : spec
            ? groups.length === 0
              ? <EmptyState icon={<Search />} title="没有匹配的接口" desc="换个关键词试试，或清空搜索框。" />
              : groups.map(([group, list]) => {
                const groupOpen = q ? true : (openGroups[group] ?? true);
                return (
                  <Collapsible key={group} open={groupOpen}
                    onOpenChange={(o) => setOpenGroups((s) => ({ ...s, [group]: o }))}
                    className="bg-card overflow-hidden rounded-lg border">
                    <CollapsibleTrigger render={(
                      <Button type="button" variant="ghost"
                        className="hover:bg-muted/50 flex h-auto min-h-12 w-full items-center justify-start gap-2.5 rounded-none px-4 py-2.5 text-left whitespace-normal" />
                    )}>
                      <ChevronRight className={cn('text-muted-foreground size-4 shrink-0 transition-transform',
                        groupOpen && 'rotate-90')} />
                      <span className="min-w-0 flex-1 truncate text-[0.9375rem] font-semibold">{group}</span>
                      <Badge variant="secondary">{list.length} 个接口</Badge>
                    </CollapsibleTrigger>
                    <CollapsibleContent>{list.map((op) => {
                      const key = `${op.method} ${op.path}`;
                      const opOpen = q ? true : !!openOps[key];
                      const reqExample = spec ? bodyExample(spec, op.requestBody) : null;
                      // 入参：path/query 参数 + 请求体字段
                      const inRows: FieldRow[] = [];
                      if (spec) {
                        for (const pRaw of op.parameters) {
                          const p = asObj(deref(spec, pRaw));
                          const schema = asObj(deref(spec, p.schema));
                          inRows.push({
                            name: asStr(p.name),
                            where: asStr(p.in) === 'path' ? '路径' : asStr(p.in) === 'query' ? '查询' : asStr(p.in) || '—',
                            type: typeLabel(spec, schema),
                            required: p.required ? '是' : '否',
                            desc: asStr(p.description) || asStr(schema.description) || '—',
                          });
                        }
                        const rbContent = asObj(op.requestBody.content);
                        for (const [ctype, mediaRaw] of Object.entries(rbContent)) {
                          const media = asObj(mediaRaw);
                          const schema = asObj(deref(spec, media.schema));
                          if (ctype === 'application/json' || ctype === 'multipart/form-data') {
                            const reqSet = new Set(asArr(schema.required).map(asStr));
                            inRows.push(...flattenFields(spec, schema, '请求体', '', reqSet));
                          } else {
                            inRows.push({
                              name: 'body', where: '请求体', type: typeLabel(spec, schema),
                              required: op.requestBody.required ? '是' : '否',
                              desc: asStr(schema.description) || `原始二进制内容（${ctype}）`,
                            });
                          }
                        }
                      }
                      // 出参：200 的 data 字段（健康检查等无信封时用整体字段）
                      const okResp = spec ? asObj(deref(spec, op.responses['200'])) : {};
                      const okContent = asObj(okResp.content);
                      const okJson = asObj(okContent['application/json']);
                      const okSchema = spec ? asObj(deref(spec, okJson.schema)) : {};
                      const dataSchema = asObj(okSchema.properties).data;
                      const isFileStream = !okJson.schema && Object.keys(okContent).length > 0;
                      const outRows: FieldRow[] = !spec || isFileStream
                        ? []
                        : dataSchema !== undefined
                          ? flattenFields(spec, dataSchema, 'data')
                          : flattenFields(spec, okSchema, '响应体');
                      const okExample = spec ? bodyExample(spec, okResp) : null;
                      const errEntries = Object.entries(op.responses).filter(([c]) => !c.startsWith('2'));
                      return (
                        <Collapsible key={key} open={opOpen}
                          onOpenChange={(o) => setOpenOps((s) => ({ ...s, [key]: o }))}>
                          <Separator />
                          <CollapsibleTrigger render={(
                            <Button type="button" variant="ghost" title={`${op.method} ${op.path} ${op.summary}`}
                              className="hover:bg-muted/50 flex h-auto min-h-12 w-full flex-nowrap items-center justify-start gap-2 rounded-none px-3 py-2 text-left whitespace-nowrap sm:gap-2.5 sm:px-4" />
                          )}>
                            <Badge variant={op.method === 'GET' ? 'secondary' : op.method === 'DELETE' ? 'destructive' : 'default'}
                              className="w-16 shrink-0 justify-center font-mono">{op.method}</Badge>
                            <span title={op.path} className="min-w-0 flex-1 truncate font-mono text-sm whitespace-nowrap">{op.path}</span>
                            <span className="max-w-[36vw] shrink-0 truncate text-sm font-medium whitespace-nowrap sm:max-w-none">{op.summary}</span>
                            <ChevronRight className={cn('text-muted-foreground size-4 shrink-0 transition-transform',
                              opOpen && 'rotate-90')} />
                          </CollapsibleTrigger>
                          <CollapsibleContent>
                            <div className="space-y-4 px-3 pt-3 pb-4 sm:px-4">
                              {op.description && (
                                <div className="bg-muted/60 flex items-start gap-2 rounded-md border-l-2 border-l-foreground/70 px-3 py-2">
                                  <Info className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                                  <p className="text-sm leading-relaxed">{op.description}</p>
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-2 text-sm">
                                <span className="text-muted-foreground inline-flex items-center gap-1.5 font-medium">
                                  {op.security ? <Lock className="size-4" /> : <ShieldCheck className="size-4" />}
                                  鉴权
                                </span>
                                {op.security
                                  ? (
                                    <>
                                      <Badge variant="secondary">需要登录 token</Badge>
                                      <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs">Authorization: Bearer &lt;token&gt;</code>
                                    </>
                                  )
                                  : <Badge variant="outline">无需登录</Badge>}
                              </div>
                              <FieldTable title="入参" rows={inRows} emptyText="无入参" />
                              {reqExample && reqExample.label === '示例'
                                && <CodeBlock label="请求示例" code={reqExample.code} />}
                              {isFileStream
                                ? (
                                  <div className="space-y-1.5">
                                    <p className="text-sm font-semibold">出参</p>
                                    <p className="text-sm leading-relaxed">文件流（application/octet-stream，Content-Disposition: attachment），非 JSON，无字段表。</p>
                                  </div>
                                )
                                : <FieldTable title="出参（data 字段）" rows={outRows} emptyText="无字段（data 为空对象）" />}
                              {okExample && okExample.label === '示例'
                                && <CodeBlock label="响应示例" code={okExample.code} />}
                              {errEntries.length > 0 && (
                                <div className="space-y-1.5">
                                  <p className="text-sm font-semibold">错误码</p>
                                  <div className="overflow-hidden rounded-md border">
                                    <Table className="min-w-[420px]">
                                      <TableHeader>
                                        <TableRow>
                                          <TableHead className="pl-3">状态码</TableHead>
                                          <TableHead className="pr-3">说明</TableHead>
                                        </TableRow>
                                      </TableHeader>
                                      <TableBody>
                                        {errEntries.map(([code, respRaw]) => {
                                          const resp = spec ? asObj(deref(spec, respRaw)) : {};
                                          return (
                                            <TableRow key={code}>
                                              <TableCell className="pl-3 whitespace-nowrap">
                                                <Badge variant="destructive">{code}</Badge>
                                              </TableCell>
                                              <TableCell className="min-w-48 pr-3 whitespace-normal">{asStr(resp.description) || '错误'}</TableCell>
                                            </TableRow>
                                          );
                                        })}
                                      </TableBody>
                                    </Table>
                                  </div>
                                </div>
                              )}
                            </div>
                          </CollapsibleContent>
                        </Collapsible>
                      );
                    })}</CollapsibleContent>
                  </Collapsible>
                );
              })
            : (
              <>
                <ErrorBanner message={`未能从 /api/openapi.json 加载接口描述（${specErr}），以下为内置静态清单，参数细节以服务端实现为准。`}
                  onRetry={load} />
                {fallback.length === 0
                  ? <EmptyState icon={<Search />} title="没有匹配的接口" desc="换个关键词试试，或清空搜索框。" />
                  : (
                    <div className="bg-card overflow-hidden rounded-lg border">
                      {fallback.map(([m, p, d]) => (
                        <div key={`${m} ${p}`} title={`${m} ${p} ${d}`}
                          className="flex flex-nowrap items-center gap-2 border-b px-3 py-3 whitespace-nowrap last:border-b-0 sm:gap-2.5 sm:px-4">
                          <Badge variant={m === 'GET' ? 'secondary' : m === 'DELETE' ? 'destructive' : 'default'}
                            className="w-16 shrink-0 justify-center font-mono">{m}</Badge>
                          <span title={p} className="min-w-0 flex-1 truncate font-mono text-sm whitespace-nowrap">{p}</span>
                          <span className="max-w-28 shrink-0 truncate text-sm font-medium whitespace-nowrap sm:max-w-none">{d.split(/[，,（(]/)[0]}</span>
                        </div>
                      ))}
                    </div>
                  )}
              </>
            )}
      </section>

      <section aria-label="S3 接口" className="space-y-3">
        <h3 className="text-base font-semibold">S3 兼容接口</h3>
        <Card>
          <CardContent className="space-y-3 pt-1">
            <SecretRow label="Endpoint" value={endpoint} />
            <SecretRow label="寻址方式" value="path-style（/{bucket}/{key}）" />
            <p className="text-[0.9375rem] leading-relaxed">
              签名：AWS SigV4，用 Access Key + Secret Key（在「Access Key」页创建，权限与桶范围在创建时设定）。
              S3 接口与管理端同端口；匿名请求按桶策略评估，策略未允许时返回 403 AccessDenied。
              错误响应为 S3 XML 格式（Code / Message）。
            </p>
          </CardContent>
        </Card>
        <div className="bg-card overflow-hidden rounded-lg border">
          {S3_OPERATIONS.map(([name, desc]) => (
            <div key={name} className="flex flex-wrap gap-x-3 gap-y-1 border-b px-4 py-3 last:border-b-0">
              <span className="w-full text-[0.9375rem] font-medium sm:w-64 sm:shrink-0">{name}</span>
              <span className="text-muted-foreground min-w-0 flex-1 text-sm leading-relaxed">{desc}</span>
            </div>
          ))}
        </div>
        <CodeBlock label="boto3（Python）对接示例" code={boto3} />
        <CodeBlock label="aws-cli 对接示例" code={awsCli} />
      </section>
    </div>
  );
}

// ---------- change password ----------

function ChangePasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [oldPw, setOldPw] = React.useState('');
  const [newPw, setNewPw] = React.useState('');
  const [confirmPw, setConfirmPw] = React.useState('');
  const [err, setErr] = React.useState('');
  const [done, setDone] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [totpEnabled, setTotpEnabled] = React.useState<boolean | null>(null);
  const [totpSecret, setTotpSecret] = React.useState('');
  const [totpUrl, setTotpUrl] = React.useState('');
  const [totpCode, setTotpCode] = React.useState('');
  const [totpMsg, setTotpMsg] = React.useState('');

  React.useEffect(() => {
    if (open) {
      setOldPw(''); setNewPw(''); setConfirmPw(''); setErr(''); setDone(false);
      setTotpSecret(''); setTotpUrl(''); setTotpCode(''); setTotpMsg('');
      api<{ enabled: boolean }>('/api/auth/totp')
        .then((r) => setTotpEnabled(r.enabled))
        .catch(() => setTotpEnabled(null));
    }
  }, [open ]);

  const totpSetup = async () => {
    setErr(''); setTotpMsg('');
    try {
      const r = await api<{ secret: string; otpauth_url: string }>('/api/auth/totp/setup', { method: 'POST' });
      setTotpSecret(r.secret); setTotpUrl(r.otpauth_url);
    } catch (e) { setErr((e as Error).message); }
  };
  const totpEnable = async () => {
    setErr(''); setTotpMsg('');
    try {
      await api('/api/auth/totp/enable', { method: 'POST', body: { code: totpCode.trim() } });
      setTotpEnabled(true); setTotpSecret(''); setTotpUrl(''); setTotpCode('');
      setTotpMsg('两步验证已启用，下次登录需输入验证码');
    } catch (e) { setErr((e as Error).message); }
  };
  const totpDisable = async () => {
    setErr(''); setTotpMsg('');
    if (!oldPw) { setErr('停用两步验证需先在上方填旧密码'); return; }
    try {
      await api('/api/auth/totp/disable', {
        method: 'POST', body: { password: oldPw, code: totpCode.trim() },
      });
      setTotpEnabled(false); setTotpCode('');
      setTotpMsg('两步验证已停用');
    } catch (e) { setErr((e as Error).message); }
  };

  const submit = async () => {
    if (newPw.length < 6) { setErr('新密码至少 6 位'); return; }
    if (newPw !== confirmPw) { setErr('两次输入的新密码不一致'); return; }
    if (newPw === oldPw) { setErr('新密码不能与旧密码相同'); return; }
    setBusy(true); setErr('');
    try {
      await api('/api/auth/change-password', {
        method: 'POST', body: { old_password: oldPw, new_password: newPw },
      });
      setDone(true);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>修改密码与两步验证</DialogTitle>
          <DialogDescription className="text-[0.9375rem] leading-relaxed">
            修改登录密码不影响 Access Key；两步验证（TOTP）启用后登录需验证码。
          </DialogDescription>
        </DialogHeader>
        {done ? (
          <>
            <Alert>
              <Check className="size-5" />
              <AlertTitle className="text-[0.9375rem]">密码已修改，下次登录请使用新密码。</AlertTitle>
            </Alert>
            <DialogFooter><Button onClick={onClose}>完成</Button></DialogFooter>
          </>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="old-pw" className="text-sm font-medium">旧密码</Label>
              <Input id="old-pw" type="password" value={oldPw} autoFocus autoComplete="current-password"
                onChange={(e) => setOldPw(e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-pw" className="text-sm font-medium">新密码（至少 6 位）</Label>
              <Input id="new-pw" type="password" value={newPw} autoComplete="new-password"
                onChange={(e) => setNewPw(e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm-pw" className="text-sm font-medium">确认新密码</Label>
              <Input id="confirm-pw" type="password" value={confirmPw} autoComplete="new-password"
                onChange={(e) => setConfirmPw(e.target.value)} required />
            </div>
            {err && <ErrorText>{err}</ErrorText>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
              <Button type="submit" disabled={busy || !oldPw || !newPw || !confirmPw}>
                {busy && <Spinner />}确认修改密码
              </Button>
            </DialogFooter>
          </form>
        )}
        <div className="space-y-3 pt-1"><Separator />
          <p className="flex items-center gap-1.5 text-[0.9375rem] font-medium">
            <KeySquare className="size-4.5" />两步验证（TOTP）
            {totpEnabled === true && <Badge variant="secondary">已启用</Badge>}
            {totpEnabled === false && <Badge variant="outline">未启用</Badge>}
          </p>
          {totpEnabled === false && !totpSecret && (
            <Button type="button" variant="outline" onClick={totpSetup}>绑定验证器</Button>
          )}
          {totpSecret && (
            <div className="space-y-2">
              <p className="text-muted-foreground text-sm leading-relaxed">
                在验证器 App（Google Authenticator 等）里手动添加密钥，或用 otpauth 链接生成二维码扫描，
                然后输入 6 位验证码确认启用。
              </p>
              <div className="flex items-center gap-2">
                <Input readOnly value={totpSecret} aria-label="TOTP 密钥"
                  className="flex-1 font-mono text-sm" onFocus={(e) => e.target.select()} />
                <CopyBtn text={totpSecret} label="复制密钥" />
              </div>
              <div className="flex items-center gap-2">
                <Input readOnly value={totpUrl} aria-label="otpauth 链接"
                  className="flex-1 font-mono text-sm" onFocus={(e) => e.target.select()} />
                <CopyBtn text={totpUrl} label="复制 otpauth 链接" />
              </div>
            </div>
          )}
          {(totpSecret || totpEnabled) && (
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="TOTP 验证码" placeholder="6 位验证码" value={totpCode}
                inputMode="numeric" maxLength={6} className="w-40"
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))} />
              {totpSecret && <Button type="button" onClick={totpEnable}>确认启用</Button>}
              {totpEnabled && (
                <Button type="button" variant="outline" className="text-destructive" onClick={totpDisable}>
                  停用（需上方旧密码）
                </Button>
              )}
            </div>
          )}
          {totpMsg && (
            <Alert>
              <Check />
              <AlertDescription>{totpMsg}</AlertDescription>
            </Alert>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}


// ---------- system settings ----------

interface AdminSettings {
  storage_prefix: string;
  multipart_part_size_mb?: number;
  virtual_host_domain?: string;
  backup_interval_hours?: number;
  backup_target_bucket?: string;
  backup_keep_count?: number;
  backup_keep?: number;
  alert_disk_pct?: number;
  alert_quota_pct?: number;
  upload_rate_mbps?: number;
  download_rate_mbps?: number;
  backup_retention_count?: number;
  alert_webhook_url?: string;
  alert_disk_threshold_percent?: number;
  alert_disk_threshold?: number;
  alert_quota_threshold_percent?: number;
  alert_quota_threshold?: number;
  oidc_issuer?: string;
  oidc_client_id?: string;
  oidc_redirect_uri?: string;
  oidc_has_secret?: boolean;
  rate_limit_upload_mbps?: number;
  rate_limit_download_mbps?: number;
  upload_rate_limit_mbps?: number;
  download_rate_limit_mbps?: number;
}

function SettingsPage() {
  const buckets = useBucketOptions();
  const [prefix, setPrefix] = React.useState('');
  const [saved, setSaved] = React.useState('');
  const [partMb, setPartMb] = React.useState('8');
  const [savedPartMb, setSavedPartMb] = React.useState('8');
  const [vDomain, setVDomain] = React.useState('');
  const [savedVDomain, setSavedVDomain] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const [msg, setMsg] = React.useState('');
  // batch-2 setting groups, each saved with a partial PUT
  const [groupBusy, setGroupBusy] = React.useState('');
  const [groupMsg, setGroupMsg] = React.useState<Record<string, string>>({});
  const [backupInterval, setBackupInterval] = React.useState('24');
  const [backupTarget, setBackupTarget] = React.useState('');
  const [backupKeep, setBackupKeep] = React.useState('7');
  const [alertWebhook, setAlertWebhook] = React.useState('');
  const [alertDisk, setAlertDisk] = React.useState('90');
  const [alertQuota, setAlertQuota] = React.useState('90');
  const [alertResult, setAlertResult] = React.useState('');
  const [oidcIssuer, setOidcIssuer] = React.useState('');
  const [oidcClientId, setOidcClientId] = React.useState('');
  const [oidcSecret, setOidcSecret] = React.useState('');
  const [oidcHasSecret, setOidcHasSecret] = React.useState(false);
  const [oidcClearSecret, setOidcClearSecret] = React.useState(false);
  const [oidcRedirect, setOidcRedirect] = React.useState('');
  const [rateUp, setRateUp] = React.useState('0');
  const [rateDown, setRateDown] = React.useState('0');

  const applySettings = React.useCallback((d: AdminSettings) => {
    setPrefix(d.storage_prefix); setSaved(d.storage_prefix);
    const mb = String(d.multipart_part_size_mb ?? 8);
    setPartMb(mb); setSavedPartMb(mb);
    setVDomain(d.virtual_host_domain ?? ''); setSavedVDomain(d.virtual_host_domain ?? '');
    setBackupInterval(String(d.backup_interval_hours ?? 24));
    setBackupTarget(d.backup_target_bucket ?? '');
    setBackupKeep(String(d.backup_keep ?? d.backup_keep_count ?? 7));
    setAlertWebhook(d.alert_webhook_url ?? '');
    setAlertDisk(String(d.alert_disk_pct ?? d.alert_disk_threshold_percent ?? 90));
    setAlertQuota(String(d.alert_quota_pct ?? d.alert_quota_threshold_percent ?? 90));
    setOidcIssuer(d.oidc_issuer ?? '');
    setOidcClientId(d.oidc_client_id ?? '');
    setOidcRedirect(d.oidc_redirect_uri ?? '');
    setOidcHasSecret(!!d.oidc_has_secret);
    setOidcSecret(''); setOidcClearSecret(false);
    setRateUp(String(d.upload_rate_mbps ?? d.rate_limit_upload_mbps ?? 0));
    setRateDown(String(d.download_rate_mbps ?? d.rate_limit_download_mbps ?? 0));
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true); setErr('');
    try {
      applySettings(await api<AdminSettings>('/api/admin/settings'));
    } catch (e) { setErr((e as Error).message); } finally { setLoading(false); }
  }, [applySettings]);
  React.useEffect(() => { load(); }, [load]);

  /** Partial settings update for one group; response re-syncs the form. */
  const saveGroup = async (group: string, body: Record<string, unknown>, okMsg: string) => {
    setGroupBusy(group); setErr('');
    setGroupMsg((m) => ({ ...m, [group]: '' }));
    try {
      const d = await api<AdminSettings>('/api/admin/settings', { method: 'PUT', body });
      if (d && typeof d === 'object' && 'storage_prefix' in d) applySettings(d);
      setGroupMsg((m) => ({ ...m, [group]: okMsg }));
    } catch (e) {
      setGroupMsg((m) => ({ ...m, [group]: `保存失败：${(e as Error).message}` }));
    } finally { setGroupBusy(''); }
  };

  const groupNote = (group: string) => groupMsg[group]
    ? (groupMsg[group].includes('失败')
      ? <ErrorText>{groupMsg[group]}</ErrorText>
      : (
        <Alert>
          <Check />
          <AlertDescription>{groupMsg[group]}</AlertDescription>
        </Alert>
      ))
    : null;

  const value = prefix.trim().replace(/\/+$/, '');
  const valid = value.length <= 256 && value.startsWith('/')
    && value.split('/').filter(Boolean).length >= 2
    && value.slice(1).split('/').every((seg) => seg && seg !== '.' && seg !== '..' && /^[A-Za-z0-9._-]+$/.test(seg));

  const partMbNum = Number(partMb);
  const partValid = Number.isInteger(partMbNum) && partMbNum >= 1 && partMbNum <= 1024;
  const dirty = value !== saved || partMb !== savedPartMb || vDomain.trim() !== savedVDomain;

  const save = async () => {
    if (!valid || !partValid) return;
    setBusy(true); setErr(''); setMsg('');
    try {
      const d = await api<AdminSettings>('/api/admin/settings', {
        method: 'PUT',
        body: { storage_prefix: value, multipart_part_size_mb: partMbNum, virtual_host_domain: vDomain.trim() },
      });
      applySettings(d);
      setMsg('已保存，立即生效。');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <PageHead title="系统设置" desc="仅管理员可修改，保存后立即生效，无需重启。" />
      {err && <ErrorBanner message={err} onRetry={load} />}
      <Card className="gap-0 py-0">
        <div className="space-y-4 px-4 py-4 sm:px-5">
          <div className="space-y-2">
            <Label htmlFor="storage-prefix" className="text-sm font-medium">存储前缀路径</Label>
            <Input id="storage-prefix" value={prefix} disabled={loading || busy}
              autoComplete="off" spellCheck={false} placeholder="如：/data/obj"
              onChange={(e) => { setPrefix(e.target.value); setMsg(''); }}
              aria-invalid={!!prefix && !valid} />
            {!!prefix && !valid && (
              <ErrorText>
                必须是绝对路径（如 /data/obj），每段可用字母、数字、点、连字符、下划线，不能包含 .. 或空段。
              </ErrorText>
            )}
            <p className="text-muted-foreground text-sm leading-relaxed">
              对象文件存放在服务端绝对路径数据目录下：
              <code className="bg-muted mx-1 rounded px-1.5 py-0.5 font-mono text-xs">data/{value || '<前缀>'}/&lt;桶名&gt;/</code>
              修改只影响之后新上传的对象，已有对象仍按原路径读取，不受影响。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="v-domain" className="text-sm font-medium">virtual-host 域名</Label>
            <Input id="v-domain" value={vDomain} disabled={loading || busy}
              autoComplete="off" spellCheck={false} placeholder="如：s3.example.com，空 = 禁用"
              onChange={(e) => { setVDomain(e.target.value); setMsg(''); }} />
            <p className="text-muted-foreground text-sm leading-relaxed">
              填写后可用 {'{桶名}.该域名'} 访问 S3（如 my-bucket.s3.example.com），
              需要泛域名 DNS 解析指向本服务；path-style 不受影响。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="part-size" className="text-sm font-medium">分片大小（MB）</Label>
            <Input id="part-size" type="number" min={1} max={1024} step={1} value={partMb}
              disabled={loading || busy} className="max-w-40"
              onChange={(e) => { setPartMb(e.target.value); setMsg(''); }}
              aria-invalid={!!partMb && !partValid} />
            {!!partMb && !partValid && (
              <ErrorText>须为 1–1024 的整数。</ErrorText>
            )}
            <p className="text-muted-foreground text-sm leading-relaxed">
              大于该大小的文件自动分片上传，每片 {partValid ? partMbNum : '—'} MB；刷新页面后对新上传生效。
            </p>
          </div>
          {msg && <Alert><Check /><AlertDescription>{msg}</AlertDescription></Alert>}
          <div className="flex gap-2">
            <Button onClick={save} disabled={loading || busy || !valid || !partValid || !dirty}>
              {busy && <Spinner />}保存
            </Button>
            <Button variant="outline"
              onClick={() => { setPrefix(saved); setPartMb(savedPartMb); setVDomain(savedVDomain); setMsg(''); }}
              disabled={loading || busy || !dirty}>还原</Button>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Archive className="size-4.5" />自动备份
          </CardTitle>
          <CardDescription className="text-[0.9375rem] leading-relaxed">
            按间隔把全部桶配置与数据清单备份到目标桶，超出保留份数的旧备份自动清理。
            间隔填 0 = 关闭自动备份（仍可手动立即备份）。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 [&>*]:min-w-0 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="backup-interval" className="text-sm font-medium">备份间隔（小时）</Label>
              <Input id="backup-interval" type="number" min={0} step={1} value={backupInterval}
                disabled={loading} onChange={(e) => setBackupInterval(e.target.value)} />
              <p className="text-muted-foreground text-sm">0 = 关闭自动备份</p>
            </div>
            <FormSelect id="backup-target" label="目标桶" value={backupTarget}
              onChange={setBackupTarget}
              options={[
                { value: '', label: '请选择目标桶' },
                ...buckets.map((b) => ({ value: b.name, label: b.name })),
              ]} />
            <div className="space-y-2">
              <Label htmlFor="backup-keep" className="text-sm font-medium">保留份数</Label>
              <Input id="backup-keep" type="number" min={1} step={1} value={backupKeep}
                disabled={loading} onChange={(e) => setBackupKeep(e.target.value)} />
              <p className="text-muted-foreground text-sm">超出后删除最旧的备份</p>
            </div>
          </div>
          {groupNote('backup')}
          <div className="flex flex-wrap gap-2">
            <Button disabled={loading || groupBusy === 'backup'
              || (Number(backupInterval) > 0 && !backupTarget)}
              onClick={() => {
                const interval = Number.parseInt(backupInterval, 10);
                const keep = Number.parseInt(backupKeep, 10);
                if (!Number.isInteger(interval) || interval < 0
                  || !Number.isInteger(keep) || keep < 1) {
                  setGroupMsg((m) => ({ ...m, backup: '保存失败：间隔须为 ≥0 的整数小时，保留份数至少 1' }));
                  return;
                }
                saveGroup('backup', {
                  backup_interval_hours: interval,
                  backup_target_bucket: backupTarget,
                  backup_keep: keep,
                }, interval > 0 ? `已保存：每 ${interval} 小时备份到「${backupTarget}」，保留 ${keep} 份`
                  : '已保存：自动备份已关闭');
              }}>
              {groupBusy === 'backup' && <Spinner />}保存备份设置
            </Button>
            <Button variant="outline" disabled={groupBusy === 'backup-run'}
              onClick={async () => {
                setGroupBusy('backup-run');
                setGroupMsg((m) => ({ ...m, backup: '' }));
                try {
                  const r = await api<Record<string, unknown>>('/api/admin/backup/run',
                    { method: 'POST' });
                  const key = typeof r?.key === 'string' ? r.key : '';
                  const msgText = typeof r?.message === 'string' ? r.message : '';
                  setGroupMsg((m) => ({
                    ...m,
                    backup: `立即备份完成${key ? `：${key}` : ''}${msgText ? `（${msgText}）` : ''}`,
                  }));
                } catch (e) {
                  setGroupMsg((m) => ({ ...m, backup: `立即备份失败：${(e as Error).message}` }));
                } finally { setGroupBusy(''); }
              }}>
              {groupBusy === 'backup-run'
                ? <Spinner /> : <Play />}
              立即备份
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Bell className="size-4.5" />告警
          </CardTitle>
          <CardDescription className="text-[0.9375rem] leading-relaxed">
            磁盘用量或桶配额用量超过阈值时，向 Webhook URL POST 告警 JSON。
            Webhook 留空 = 不发送（仍可手动检查当前状态）。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-2">
            <Label htmlFor="alert-webhook" className="text-sm font-medium">告警 Webhook URL</Label>
            <Input id="alert-webhook" value={alertWebhook} disabled={loading}
              autoComplete="off" spellCheck={false}
              placeholder="https://example.com/alert（空 = 不发送）"
              onChange={(e) => setAlertWebhook(e.target.value)} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="alert-disk" className="text-sm font-medium">磁盘用量阈值（%）</Label>
              <Input id="alert-disk" type="number" min={1} max={100} step={1} value={alertDisk}
                disabled={loading} onChange={(e) => setAlertDisk(e.target.value)} />
              <p className="text-muted-foreground text-sm">数据盘使用率超过该值告警</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="alert-quota" className="text-sm font-medium">配额用量阈值（%）</Label>
              <Input id="alert-quota" type="number" min={1} max={100} step={1} value={alertQuota}
                disabled={loading} onChange={(e) => setAlertQuota(e.target.value)} />
              <p className="text-muted-foreground text-sm">任一桶用量达到其配额的该比例告警</p>
            </div>
          </div>
          {groupNote('alerts')}
          {alertResult && (
            <ScrollArea className="bg-muted/60 max-h-64 rounded-md border"><pre className="px-3.5 py-3 font-mono text-sm leading-relaxed whitespace-pre-wrap break-all">
              {alertResult}
            </pre></ScrollArea>
          )}
          <div className="flex flex-wrap gap-2">
            <Button disabled={loading || groupBusy === 'alerts'} onClick={() => {
              const disk = Number.parseInt(alertDisk, 10);
              const quota = Number.parseInt(alertQuota, 10);
              if (![disk, quota].every((n) => Number.isInteger(n) && n >= 1 && n <= 100)) {
                setGroupMsg((m) => ({ ...m, alerts: '保存失败：阈值须为 1–100 的整数百分比' }));
                return;
              }
              saveGroup('alerts', {
                alert_webhook_url: alertWebhook.trim(),
                alert_disk_pct: disk,
                alert_quota_pct: quota,
              }, '告警设置已保存');
            }}>
              {groupBusy === 'alerts' && <Spinner />}保存告警设置
            </Button>
            <Button variant="outline" disabled={groupBusy === 'alerts-check'} onClick={async () => {
              setGroupBusy('alerts-check'); setAlertResult('');
              setGroupMsg((m) => ({ ...m, alerts: '' }));
              try {
                const r = await api<unknown>('/api/admin/alerts/check', { method: 'POST' });
                const obj = (r ?? {}) as Record<string, unknown>;
                const lines: string[] = [];
                if (typeof obj.message === 'string') lines.push(obj.message);
                const list = Array.isArray(obj.alerts) ? obj.alerts
                  : Array.isArray(obj.checks) ? obj.checks
                    : Array.isArray(obj.items) ? obj.items : null;
                if (list) {
                  if (list.length === 0) lines.push('检查完成：当前无告警。');
                  for (const item of list) {
                    lines.push(typeof item === 'string' ? item : JSON.stringify(item));
                  }
                }
                if (lines.length === 0) lines.push(JSON.stringify(r, null, 2));
                setAlertResult(lines.join('\n'));
                setGroupMsg((m) => ({ ...m, alerts: '告警检查完成，结果见下方' }));
              } catch (e) {
                setGroupMsg((m) => ({ ...m, alerts: `告警检查失败：${(e as Error).message}` }));
              } finally { setGroupBusy(''); }
            }}>
              {groupBusy === 'alerts-check'
                ? <Spinner /> : <Play />}
              立即检查
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Gauge className="size-4.5" />限速
          </CardTitle>
          <CardDescription className="text-[0.9375rem] leading-relaxed">
            全局上传 / 下载速率上限（MB/s），0 = 不限速。对 REST 与 S3 接口的新请求生效。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="rate-up" className="text-sm font-medium">上传限速（MB/s）</Label>
              <Input id="rate-up" type="number" min={0} step="any" value={rateUp}
                disabled={loading} onChange={(e) => setRateUp(e.target.value)} />
              <p className="text-muted-foreground text-sm">0 = 不限</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="rate-down" className="text-sm font-medium">下载限速（MB/s）</Label>
              <Input id="rate-down" type="number" min={0} step="any" value={rateDown}
                disabled={loading} onChange={(e) => setRateDown(e.target.value)} />
              <p className="text-muted-foreground text-sm">0 = 不限</p>
            </div>
          </div>
          {groupNote('rate')}
          <Button disabled={loading || groupBusy === 'rate'} onClick={() => {
            const up = Number(rateUp); const down = Number(rateDown);
            if (![up, down].every((n) => Number.isFinite(n) && n >= 0)) {
              setGroupMsg((m) => ({ ...m, rate: '保存失败：限速须为 ≥0 的数字，0 表示不限' }));
              return;
            }
            saveGroup('rate', {
              upload_rate_mbps: up,
              download_rate_mbps: down,
            }, `限速已保存：上传 ${up > 0 ? `${up} MB/s` : '不限'}，下载 ${down > 0 ? `${down} MB/s` : '不限'}`);
          }}>
            {groupBusy === 'rate' && <Spinner />}保存限速
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Globe className="size-4.5" />OIDC 单点登录（SSO）
          </CardTitle>
          <CardDescription className="text-[0.9375rem] leading-relaxed">
            配置后登录页会出现「使用 SSO 登录」。Issuer 填身份提供方地址
            （如 https://accounts.google.com 或自建 Keycloak 的 realm 地址），
            Redirect URI 须与提供方后台登记的一致，一般为
            {' '}<code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs">
              {window.location.origin}/api/auth/oidc/callback
            </code>。
            Client Secret 只写入不回显；清空 Issuer 或 Client ID 即停用 SSO。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-2">
            <Label htmlFor="oidc-issuer" className="text-sm font-medium">Issuer</Label>
            <Input id="oidc-issuer" value={oidcIssuer} disabled={loading}
              autoComplete="off" spellCheck={false}
              placeholder="https://idp.example.com/realms/main"
              onChange={(e) => setOidcIssuer(e.target.value)} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="oidc-client-id" className="text-sm font-medium">Client ID</Label>
              <Input id="oidc-client-id" value={oidcClientId} disabled={loading}
                autoComplete="off" spellCheck={false}
                onChange={(e) => setOidcClientId(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="oidc-secret" className="text-sm font-medium">Client Secret</Label>
              <Input id="oidc-secret" type="password" value={oidcSecret} disabled={loading}
                autoComplete="new-password"
                placeholder={oidcHasSecret ? '已设置（留空不修改）' : '尚未设置'}
                onChange={(e) => { setOidcSecret(e.target.value); setOidcClearSecret(false); }} />
              <p className="text-muted-foreground text-sm">
                {oidcHasSecret ? '服务端已保存 Secret，不会回显。' : '服务端尚未保存 Secret。'}
              </p>
            </div>
          </div>
          {oidcHasSecret && (
            <Label htmlFor="oidc-clear-secret" className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[0.9375rem]">
              <Checkbox id="oidc-clear-secret" checked={oidcClearSecret} aria-label="保存时清除已保存的 Client Secret"
                className="size-5 shrink-0"
                onCheckedChange={(c) => { setOidcClearSecret(!!c); if (c) setOidcSecret(''); }} />
              保存时清除已保存的 Client Secret
            </Label>
          )}
          <div className="space-y-2">
            <Label htmlFor="oidc-redirect" className="text-sm font-medium">Redirect URI</Label>
            <Input id="oidc-redirect" value={oidcRedirect} disabled={loading}
              autoComplete="off" spellCheck={false}
              placeholder={`${window.location.origin}/api/auth/oidc/callback`}
              onChange={(e) => setOidcRedirect(e.target.value)} />
          </div>
          {groupNote('oidc')}
          <Button disabled={loading || groupBusy === 'oidc'} onClick={() => {
            const body: Record<string, unknown> = {
              oidc_issuer: oidcIssuer.trim(),
              oidc_client_id: oidcClientId.trim(),
              oidc_redirect_uri: oidcRedirect.trim(),
            };
            if (oidcSecret) body.oidc_client_secret = oidcSecret;
            else if (oidcClearSecret) body.oidc_client_secret = '';
            saveGroup('oidc', body,
              oidcIssuer.trim() && oidcClientId.trim()
                ? 'OIDC 设置已保存，登录页将显示「使用 SSO 登录」'
                : 'OIDC 设置已保存（Issuer/Client ID 为空，SSO 未启用）');
          }}>
            {groupBusy === 'oidc' && <Spinner />}保存 OIDC 设置
          </Button>
        </CardContent>
      </Card>

      <AdminExtras />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">备份与导出</CardTitle>
          <CardDescription className="text-[0.9375rem] leading-relaxed">
            导出全部桶配置、策略、生命周期、用户与密钥清单为 JSON（不含密码哈希与密钥 secret）。
            单桶数据在桶设置「高级」里打包 zip 下载。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" onClick={() =>
            exportConfigJson().catch((e) => setErr((e as Error).message))}>
            <Archive />导出配置 JSON
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">HTTPS 与域名接入</CardTitle>
          <CardDescription className="text-[0.9375rem] leading-relaxed">
            本服务监听 9000 端口（HTTP）。把域名解析到服务器后，用 Caddy 或 Nginx 反代即可获得 HTTPS；
            反代后建议给服务设置环境变量 TRUST_PROXY_HEADERS=1，桶策略的来源 IP 与 SecureTransport
            条件会按转发头判断（仅在可信反代后开启）。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Caddy（自动证书，推荐）</p>
            <pre className="bg-muted/60 overflow-x-auto rounded-md border px-3.5 py-3 font-mono text-sm leading-relaxed">{'s3.example.com {\n    reverse_proxy 127.0.0.1:9000\n}'}</pre>
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Nginx</p>
            <pre className="bg-muted/60 overflow-x-auto rounded-md border px-3.5 py-3 font-mono text-sm leading-relaxed">{'server {\n    listen 443 ssl;\n    server_name s3.example.com;\n    ssl_certificate /path/fullchain.pem;\n    ssl_certificate_key /path/privkey.pem;\n    client_max_body_size 0;\n    location / {\n        proxy_pass http://127.0.0.1:9000;\n        proxy_set_header Host $host;\n        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n        proxy_set_header X-Forwarded-Proto $scheme;\n    }\n}'}</pre>
          </div>
          <p className="text-muted-foreground text-sm leading-relaxed">
            virtual-host 风格（{'{桶名}.s3.example.com'}）需要泛域名解析 *.s3.example.com
            与泛域名证书（Caddy 用 DNS 验证），并在上方「virtual-host 域名」填 s3.example.com。
            S3 客户端 endpoint 填 https://s3.example.com 即可，path-style 与 virtual-host 都支持。
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

// ---------- console shell ----------

function Shell({ user, route, dark, onToggleTheme, onLogout }: {
  user: User; route: Route; dark: boolean;
  onToggleTheme: () => void; onLogout: () => void;
}) {
  const [collapsed, setCollapsed] = React.useState(
    () => localStorage.getItem('os-sidebar-collapsed') === '1');
  const [pwOpen, setPwOpen] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);

  React.useEffect(() => {
    localStorage.setItem('os-sidebar-collapsed', collapsed ? '1' : '0');
  }, [collapsed]);

  const isAdmin = user.role === 'admin';
  const roleLabel = user.role ? ROLE_LABEL[user.role] : '用户';
  const nav: { name: Route['name'][]; label: string; hash: string; icon: React.ReactNode; group: string }[] = [
    { name: ['dashboard'], label: '仪表盘', hash: '#/dashboard', icon: <LayoutDashboard />, group: '概览' },
    { name: ['lens'], label: '数据分析', hash: '#/lens', icon: <ChartColumn />, group: '概览' },
    { name: ['buckets', 'bucket', 'bucket-settings'], label: '存储桶', hash: '#/buckets', icon: <HardDrive />, group: '存储' },
    { name: ['search'], label: '高级搜索', hash: '#/search', icon: <ScanSearch />, group: '存储' },
    { name: ['recycle'], label: '回收站', hash: '#/recycle', icon: <Recycle />, group: '存储' },
    { name: ['share-links'], label: '分享链接', hash: '#/share-links', icon: <Share2 />, group: '存储' },
    { name: ['access-keys'], label: 'Access Key', hash: '#/access-keys', icon: <KeyRound />, group: '存储' },
    // User management is admin-only; normal users never see the entry.
    ...(isAdmin
      ? [{ name: ['users'] as Route['name'][], label: '用户管理', hash: '#/users', icon: <Users />, group: '系统' }]
      : []),
    { name: ['docs'], label: '接口文档', hash: '#/docs', icon: <BookOpen />, group: '系统' },
    ...(isAdmin
      ? [{ name: ['audit'] as Route['name'][], label: '审计', hash: '#/audit', icon: <ScrollText />, group: '系统' }]
      : []),
    ...(isAdmin
      ? [{ name: ['settings'] as Route['name'][], label: '系统设置', hash: '#/settings', icon: <Settings />, group: '系统' }]
      : []),
  ];
  const groups = [...new Set(nav.map((n) => n.group))];
  const title = route.name === 'bucket' || route.name === 'bucket-settings' ? route.bucket
    : nav.find((n) => n.name.includes(route.name))?.label ?? '控制台';
  const avatarText = user.username.trim().slice(0, 1).toUpperCase() || 'A';

  return (
    <TooltipProvider>
    <SidebarProvider open={!collapsed} onOpenChange={(o) => setCollapsed(!o)}
      className="bg-background min-h-dvh"
      style={{ '--sidebar-width': '15rem', '--sidebar-width-icon': '4.75rem' } as React.CSSProperties}>
      <Sidebar collapsible="icon" aria-label="控制台导航">
        <SidebarHeader className="min-h-16 justify-center border-b px-3">
          <Tooltip>
            <TooltipTrigger render={(
              <Button type="button" variant="ghost" onClick={() => go('#/dashboard')}
                aria-label="ObjectStore 仪表盘"
                className="flex h-auto min-h-11 w-full min-w-0 items-center justify-start gap-2.5 px-1 text-left whitespace-normal group-data-[collapsible=icon]:justify-center" />
            )}>
              <span className="bg-sidebar-primary text-sidebar-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-md">
                <Database className="size-4.5" />
              </span>
              <span className="min-w-0 group-data-[collapsible=icon]:hidden">
                <span className="block truncate text-base leading-tight font-semibold tracking-tight">ObjectStore</span>
                <span className="text-muted-foreground block truncate text-sm leading-tight">对象存储控制台</span>
              </span>
            </TooltipTrigger>
            <TooltipContent>ObjectStore 仪表盘</TooltipContent>
          </Tooltip>
        </SidebarHeader>

        <SidebarContent>
          <nav aria-label="后台功能">
            {groups.map((group) => (
              <SidebarGroup key={group} className="mb-5 last:mb-0">
                <SidebarGroupLabel>{group}</SidebarGroupLabel>
                <SidebarMenu>
                  {nav.filter((n) => n.group === group).map((n) => (
                    <SidebarMenuItem key={n.hash}>
                      <SidebarMenuButton isActive={n.name.includes(route.name)}
                        tooltip={n.label} onClick={() => go(n.hash)}
                        className="min-h-11 text-[0.9375rem] [&_svg]:size-5">
                        {n.icon}
                        <span className="min-w-0 truncate">{n.label}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroup>
            ))}
          </nav>
        </SidebarContent>

        <SidebarFooter className="border-t">
          <div className="flex items-center gap-3 rounded-md px-2 py-1.5 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:px-0">
            <Avatar className="size-10 shrink-0">
              <AvatarFallback className="bg-primary text-primary-foreground text-base font-semibold">
                {avatarText}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
              <p className="truncate text-[0.9375rem] leading-tight font-semibold">{user.username}</p>
              <p className="text-muted-foreground truncate text-sm leading-tight">{roleLabel}</p>
            </div>
            <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="shrink-0"
              aria-label="退出登录" onClick={onLogout}><LogOut /></Button>} /><TooltipContent>退出登录</TooltipContent></Tooltip>
          </div>
        </SidebarFooter>
      </Sidebar>

      <SidebarInset>
        <header className="bg-sidebar border-sidebar-border sticky top-0 z-20 flex min-h-16 items-center gap-2 border-b px-3 sm:gap-3 sm:px-5 lg:px-7">
          <Tooltip>
            <TooltipTrigger render={(
              <Button variant="ghost" size="icon" className="hidden shrink-0 lg:inline-flex"
                aria-label={collapsed ? '展开左侧栏' : '折叠左侧栏'}
                onClick={() => setCollapsed((v) => !v)} />
            )}>
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </TooltipTrigger>
            <TooltipContent>{collapsed ? '展开左侧栏' : '折叠左侧栏'}</TooltipContent>
          </Tooltip>
          <div className="min-w-0 flex-1">
            <Breadcrumb aria-label="当前位置" className="hidden sm:block">
              <BreadcrumbList className="gap-1 text-sm">
                <BreadcrumbItem>
                  <Boxes className="size-4" />
                  <BreadcrumbPage className="text-muted-foreground">控制台</BreadcrumbPage>
                </BreadcrumbItem>
                {(route.name === 'bucket' || route.name === 'bucket-settings') && (
                  <>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem><BreadcrumbPage className="text-muted-foreground">存储桶</BreadcrumbPage></BreadcrumbItem>
                  </>
                )}
                {route.name === 'bucket-settings' && (
                  <>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem><BreadcrumbPage className="text-muted-foreground">桶设置</BreadcrumbPage></BreadcrumbItem>
                  </>
                )}
              </BreadcrumbList>
            </Breadcrumb>
            <h1 className="truncate text-lg leading-tight font-semibold tracking-tight sm:text-xl">{title}</h1>
          </div>
          <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" className="shrink-0" onClick={onToggleTheme}
            aria-label="切换深浅色">
            {dark ? <Sun /> : <Moon />}
          </Button>} /><TooltipContent>切换深浅色</TooltipContent></Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="用户菜单"
              render={<Button variant="ghost" className="h-auto min-h-11 max-w-[11rem] shrink-0 px-1.5 sm:px-2" />}>
              <Avatar className="size-9 shrink-0">
                <AvatarFallback className="bg-primary text-primary-foreground text-sm font-semibold">
                  {avatarText}
                </AvatarFallback>
              </Avatar>
              <span className="hidden min-w-0 text-left md:block">
                <span className="block max-w-28 truncate leading-tight font-semibold">{user.username}</span>
                <span className="text-muted-foreground block max-w-28 truncate text-sm leading-tight">{roleLabel}</span>
              </span>
              <ChevronsUpDown className="text-muted-foreground hidden size-4 sm:block" />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuGroup>
                <DropdownMenuLabel>
                  <span className="block truncate font-semibold">{user.username}</span>
                  <span className="text-muted-foreground block truncate text-sm">{roleLabel}</span>
                </DropdownMenuLabel>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setPwOpen(true)}><Lock />修改密码 / 两步验证</DropdownMenuItem>
              <DropdownMenuItem onClick={onLogout}><LogOut />退出登录</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        <main className="mx-auto w-full min-w-0 max-w-[1440px] flex-1 px-3 py-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:px-5 sm:py-6 lg:px-7 lg:pb-6">
          {route.name === 'dashboard' && <DashboardPage />}
          {route.name === 'buckets' && <BucketsPage isAdmin={isAdmin} />}
          {route.name === 'bucket' && (
            <BucketPage key={route.bucket} bucket={route.bucket} prefix={route.prefix} />
          )}
          {route.name === 'bucket-settings' && (
            <BucketSettingsPage key={route.bucket} bucket={route.bucket} tab={route.tab} />
          )}
          {route.name === 'search' && <SearchPage key={route.bucket} initialBucket={route.bucket} />}
          {route.name === 'recycle' && <RecyclePage />}
          {route.name === 'share-links' && <ShareLinksPage />}
          {route.name === 'lens' && <LensPage />}
          {route.name === 'access-keys' && <AccessKeysPage isAdmin={isAdmin} />}
          {route.name === 'users' && (isAdmin
            ? <UsersPage currentUserId={user.id} />
            : (
              <EmptyState icon={<Lock />} title="无权访问"
                desc="用户管理仅管理员可用。你的桶与 Access Key 在左侧导航中管理。"
                action={<Button onClick={() => go('#/dashboard')}>回到仪表盘</Button>} />
            ))}
          {route.name === 'docs' && <DocsPage />}
          {route.name === 'audit' && (isAdmin
            ? <AuditPage />
            : (
              <EmptyState icon={<Lock />} title="无权访问"
                desc="审计日志仅管理员可用。"
                action={<Button onClick={() => go('#/dashboard')}>回到仪表盘</Button>} />
            ))}
          {route.name === 'settings' && (isAdmin
            ? <SettingsPage />
            : (
              <EmptyState icon={<Lock />} title="无权访问"
                desc="系统设置仅管理员可用。"
                action={<Button onClick={() => go('#/dashboard')}>回到仪表盘</Button>} />
            ))}
        </main>
      </SidebarInset>

      <nav aria-label="底部导航"
        className="bg-sidebar border-sidebar-border fixed inset-x-0 bottom-0 z-40 border-t pb-[env(safe-area-inset-bottom)] lg:hidden">
        <ul className="flex">
          {nav.filter((n) => ['#/dashboard', '#/buckets', '#/search', '#/access-keys']
            .includes(n.hash)).map((n) => {
            const active = n.name.includes(route.name);
            return (
              <li key={n.hash} className="flex-1">
                <Button type="button" variant="ghost" aria-current={active ? 'page' : undefined}
                  onClick={() => go(n.hash)}
                  className={cn('relative flex h-auto min-h-14 w-full flex-col items-center justify-center gap-1 rounded-none px-1 py-2 text-xs font-medium whitespace-normal [&_svg]:size-5',
                    active ? 'text-foreground' : 'text-muted-foreground')}>
                  <span aria-hidden className={cn('absolute top-0 h-0.5 w-10 rounded-full transition-opacity',
                    active ? 'bg-foreground opacity-100' : 'bg-transparent opacity-0')} />
                  {n.icon}
                  <span className="max-w-full truncate">{n.label}</span>
                </Button>
              </li>
            );
          })}
          <li className="flex-1">
            <Button type="button" variant="ghost" aria-haspopup="dialog"
              aria-current={!['dashboard', 'buckets', 'bucket', 'bucket-settings', 'search', 'access-keys']
                .includes(route.name) ? 'page' : undefined}
              onClick={() => setMoreOpen(true)}
              className={cn('relative flex h-auto min-h-14 w-full flex-col items-center justify-center gap-1 rounded-none px-1 py-2 text-xs font-medium whitespace-normal [&_svg]:size-5',
                !['dashboard', 'buckets', 'bucket', 'bucket-settings', 'search', 'access-keys']
                  .includes(route.name) ? 'text-foreground' : 'text-muted-foreground')}>
              <span aria-hidden className={cn('absolute top-0 h-0.5 w-10 rounded-full transition-opacity',
                !['dashboard', 'buckets', 'bucket', 'bucket-settings', 'search', 'access-keys']
                  .includes(route.name) ? 'bg-foreground opacity-100' : 'bg-transparent opacity-0')} />
              <Menu />
              <span className="max-w-full truncate">更多</span>
            </Button>
          </li>
        </ul>
      </nav>

      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>全部功能</SheetTitle>
            <SheetDescription className="text-[0.9375rem] leading-relaxed">
              {user.username} · {roleLabel}
            </SheetDescription>
          </SheetHeader>
          <nav aria-label="全部功能" className="min-h-0 flex-1 space-y-5 overflow-y-auto">
            {groups.map((group) => (
              <div key={group} className="space-y-1">
                <p className="text-muted-foreground px-2 text-sm font-medium">{group}</p>
                {nav.filter((n) => n.group === group).map((n) => {
                  const active = n.name.includes(route.name);
                  return (
                    <Button key={n.hash} type="button" variant="ghost"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => { setMoreOpen(false); go(n.hash); }}
                      className={cn('flex h-auto min-h-12 w-full items-center justify-start gap-3 px-2.5 text-left text-[0.9375rem] font-medium whitespace-normal [&_svg]:size-5',
                        active ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/60')}>
                      {n.icon}
                      <span className="min-w-0 flex-1 truncate">{n.label}</span>
                      {active && <Check className="size-4 shrink-0" />}
                    </Button>
                  );
                })}
              </div>
            ))}
          </nav>
          <SheetFooter>
            <Button variant="outline" onClick={() => { setMoreOpen(false); setPwOpen(true); }}>
              <Lock />修改密码 / 两步验证
            </Button>
            <Button variant="outline" onClick={() => { setMoreOpen(false); onLogout(); }}>
              <LogOut />退出登录
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <ChangePasswordDialog open={pwOpen} onClose={() => setPwOpen(false)} />
      <Toaster theme={dark ? 'dark' : 'light'} position="top-center" />
    </SidebarProvider>
    </TooltipProvider>
  );
}

// ---------- app root: admin login required for everything ----------

export default function App() {
  const { dark, toggle } = useTheme();
  const [user, setUser] = React.useState<User | null>(null);
  const [ready, setReady] = React.useState(false);
  const [route, setRoute] = React.useState<Route>(() => parseHash());
  const [oidcError, setOidcError] = React.useState('');

  React.useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  React.useEffect(() => {
    // OIDC callback lands back here with #oidc_token=… or #oidc_error=…
    // (possibly after a route, e.g. #/login?oidc_token=…). Consume + clean.
    const hash = window.location.hash;
    const tokenMatch = hash.match(/(?:^|[#?&])oidc_token=([^&]+)/);
    const errorMatch = hash.match(/(?:^|[#?&])oidc_error=([^&]+)/);
    if (tokenMatch) {
      try { setToken(decodeURIComponent(tokenMatch[1])); } catch { setToken(tokenMatch[1]); }
      window.history.replaceState(null, '',
        `${window.location.pathname}${window.location.search}#/dashboard`);
      setRoute(parseHash());
    } else if (errorMatch) {
      let detail = errorMatch[1];
      try { detail = decodeURIComponent(detail); } catch { /* keep raw */ }
      setOidcError(`SSO 登录失败：${detail}。可改用用户名密码登录，或联系管理员检查 OIDC 配置。`);
      window.history.replaceState(null, '',
        `${window.location.pathname}${window.location.search}#/login`);
      setRoute(parseHash());
    }
    if (!getToken()) { setReady(true); return; }
    api<User>('/api/auth/me')
      .then(setUser)
      .catch(() => setToken(null))
      .finally(() => setReady(true));
  }, []);

  const logout = React.useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setToken(null); setUser(null);
    go('#/login');
  }, []);

  // Session expired mid-use: any 401 drops back to the login page.
  React.useEffect(() => {
    const onUnauthorized = () => { setToken(null); setUser(null); go('#/login'); };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  // Route guards: unauthenticated sees only login; authenticated skips login.
  React.useEffect(() => {
    if (!ready) return;
    if (!user && route.name !== 'login') go('#/login');
    if (user && route.name === 'login') go('#/dashboard');
  }, [ready, user, route]);

  if (!ready) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner className="text-muted-foreground size-6" aria-label="加载中" />
      </div>
    );
  }
  if (!user) {
    return (
      <TooltipProvider>
        <LoginPage dark={dark} onToggleTheme={toggle} oidcError={oidcError}
          onLogin={(u) => { setUser(u); go('#/dashboard'); }} />
        <Toaster theme={dark ? 'dark' : 'light'} position="top-center" />
      </TooltipProvider>
    );
  }
  return <Shell user={user} route={route.name === 'login' ? { name: 'dashboard' } : route}
    dark={dark} onToggleTheme={toggle} onLogout={logout} />;
}
