import * as React from 'react';
import {
  Activity, ArchiveRestore, BellRing, Camera, Check, CircleArrowUp, CloudUpload,
  Copy, Crop, DatabaseBackup, Download, FileImage, HeartPulse, Keyboard,
  ListChecks, LoaderCircle, Play, RefreshCw, RotateCcw, Scaling, ShieldCheck,
  Terminal, Timer, TriangleAlert, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  api, bucketPath, postForm, previewBlob, thumbnailBlob,
  type BatchJob, type Bucket, type ExifResult, type HealthDetail,
  type IntegrityReport, type LogLine, type NotificationQueueItem,
  type ObjectContent, type ReplicationStatus, type RestoreResult,
  type SseStatus, type UpdateCheck,
} from '@/lib/api';
import { cn, fmtDate, fmtNum, fmtSize } from '@/lib/utils';

/*
 * Batch-3 additions (image tools, online editor, context menu, restore-zip,
 * batch jobs, admin ops cards). Same visual rules as App.tsx: CSS-variable
 * colours only, detail text >=14px, touch targets >=44px on mobile.
 */

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico'];
const TEXT_EXTS = [
  'txt', 'md', 'markdown', 'json', 'jsonl', 'ndjson', 'xml', 'yml', 'yaml',
  'toml', 'csv', 'log', 'ini', 'conf', 'sh', 'html', 'css', 'js', 'ts',
];

const extOf = (key: string) => key.split('.').pop()?.toLowerCase() ?? '';

export const isImageKey = (key: string, contentType?: string) =>
  IMAGE_EXTS.includes(extOf(key)) || (contentType ?? '').startsWith('image/');

export const isTextKey = (key: string, contentType?: string) =>
  TEXT_EXTS.includes(extOf(key))
  || (contentType ?? '').startsWith('text/')
  || /json|xml|yaml/.test(contentType ?? '');

function MiniCopy({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = React.useState(false);
  return (
    <Button variant="outline" size="sm" onClick={async () => {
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

function Field({ id, label, hint, children }: {
  id: string; label: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      {children}
      {hint && <p className="text-muted-foreground text-sm leading-relaxed">{hint}</p>}
    </div>
  );
}

function Pick<T extends string>({ id, label, value, onChange, options, hint }: {
  id: string; label: string; value: T; onChange: (v: T) => void;
  options: { value: T; label: string }[]; hint?: string;
}) {
  return (
    <Field id={id} label={label} hint={hint}>
      <Select items={options} value={value} onValueChange={(v) => v && onChange(v as T)}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  );
}

const errText = (e: unknown) => (e as Error).message || '请求失败';

// ---------- list thumbnail (w=96, icon fallback) ----------

export function ObjectThumb({ bucket, objectKey }: { bucket: string; objectKey: string }) {
  const [url, setUrl] = React.useState('');
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    let alive = true;
    let objectUrl = '';
    setUrl(''); setFailed(false);
    thumbnailBlob(bucket, objectKey, 96)
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [bucket, objectKey]);
  if (failed || !url) {
    return <FileImage className="text-muted-foreground size-5 shrink-0" aria-hidden />;
  }
  return (
    <img src={url} alt="" loading="lazy"
      className="bg-muted size-10 shrink-0 rounded-md border object-cover" />
  );
}

// ---------- inline preview (drawer 预览 tab) ----------

export function InlinePreview({ bucket, objectKey }: { bucket: string; objectKey: string }) {
  const [url, setUrl] = React.useState('');
  const [text, setText] = React.useState('');
  const [kind, setKind] = React.useState<'image' | 'pdf' | 'video' | 'audio' | 'text' | 'other'>('other');
  const [err, setErr] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  React.useEffect(() => {
    let alive = true;
    let objectUrl = '';
    setLoading(true); setErr(''); setText(''); setUrl('');
    previewBlob(bucket, objectKey)
      .then(async (blob) => {
        if (!alive) return;
        const type = blob.type || '';
        const ext = extOf(objectKey);
        if (type.startsWith('image/')) setKind('image');
        else if (type === 'application/pdf' || ext === 'pdf') setKind('pdf');
        else if (type.startsWith('video/')) setKind('video');
        else if (type.startsWith('audio/')) setKind('audio');
        else if (type.startsWith('text/') || TEXT_EXTS.includes(ext)) {
          setKind('text');
          const raw = await blob.slice(0, 512 * 1024).text();
          if (alive) setText(raw + (blob.size > 512 * 1024 ? '\n…（仅显示前 512 KB）' : ''));
          return;
        } else setKind('other');
        objectUrl = URL.createObjectURL(blob);
        if (alive) setUrl(objectUrl);
      })
      .catch((e) => { if (alive) setErr(errText(e)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [bucket, objectKey]);
  if (loading) {
    return (
      <p className="text-muted-foreground flex items-center gap-2 text-sm">
        <LoaderCircle className="size-4 animate-spin" />加载预览…
      </p>
    );
  }
  if (err) return <p role="alert" className="text-destructive text-sm leading-relaxed">{err}</p>;
  if (kind === 'image' && url) {
    return <img src={url} alt={objectKey} className="max-h-[55dvh] w-full rounded-md border object-contain" />;
  }
  if (kind === 'pdf' && url) return <iframe src={url} title="PDF 预览" className="h-[55dvh] w-full rounded-md border" />;
  if (kind === 'video' && url) {
    // eslint-disable-next-line jsx-a11y/media-has-caption
    return <video src={url} controls className="max-h-[55dvh] w-full rounded-md" />;
  }
  if (kind === 'audio' && url) {
    // eslint-disable-next-line jsx-a11y/media-has-caption
    return <audio src={url} controls className="w-full" />;
  }
  if (kind === 'text') {
    return (
      <pre className="bg-muted/60 max-h-[55dvh] overflow-auto rounded-md border px-3.5 py-3 font-mono text-sm leading-relaxed whitespace-pre-wrap break-all">{text}</pre>
    );
  }
  return <p className="text-muted-foreground text-[15px] leading-relaxed">该类型不支持在线预览，请下载后查看。</p>;
}

// ---------- replication status line (drawer 详情 tab) ----------

export function ReplicationStatusLine({ bucket, objectKey }: { bucket: string; objectKey: string }) {
  const [st, setSt] = React.useState<ReplicationStatus | null>(null);
  const [err, setErr] = React.useState('');
  React.useEffect(() => {
    let alive = true;
    setSt(null); setErr('');
    api<ReplicationStatus>(
      `${bucketPath(bucket)}/replication-status?key=${encodeURIComponent(objectKey)}`)
      .then((r) => { if (alive) setSt(r); })
      .catch((e) => { if (alive) setErr(errText(e)); });
    return () => { alive = false; };
  }, [bucket, objectKey]);
  return (
    <div className="flex flex-wrap items-center gap-2 text-[15px]">
      <span className="text-muted-foreground w-20 shrink-0">复制状态</span>
      {err && <span className="text-muted-foreground text-sm">暂不可用（{err}）</span>}
      {!err && !st && (
        <span className="text-muted-foreground flex items-center gap-1.5 text-sm">
          <LoaderCircle className="size-4 animate-spin" />查询中…
        </span>
      )}
      {st && (st.replicated
        ? (
          <>
            <Badge variant="secondary"><Check />已复制</Badge>
            <span className="text-muted-foreground text-sm">
              {st.target_bucket ? `目标桶 ${st.target_bucket}` : ''}
              {st.replicated_at ? ` · ${fmtDate(st.replicated_at)}` : ''}
            </span>
          </>
        )
        : <Badge variant="outline">尚未复制</Badge>)}
    </div>
  );
}

// ---------- image tools: EXIF + crop/compress/resize ----------

type TransformOp = 'crop' | 'compress' | 'resize';

function derivedKey(key: string, op: TransformOp): string {
  const dot = key.lastIndexOf('.');
  const slash = key.lastIndexOf('/');
  const suffix = op === 'crop' ? '-crop' : op === 'compress' ? '-compressed' : '-resized';
  return dot > slash ? `${key.slice(0, dot)}${suffix}${key.slice(dot)}` : `${key}${suffix}`;
}

export function ImageTools({ bucket, objectKey, onDone }: {
  bucket: string; objectKey: string; onDone: () => void;
}) {
  const [exif, setExif] = React.useState<ExifResult | null>(null);
  const [exifErr, setExifErr] = React.useState('');
  const [op, setOp] = React.useState<TransformOp>('compress');
  const [x, setX] = React.useState('0');
  const [y, setY] = React.useState('0');
  const [width, setWidth] = React.useState('');
  const [height, setHeight] = React.useState('');
  const [quality, setQuality] = React.useState('80');
  const [outputKey, setOutputKey] = React.useState(() => derivedKey(objectKey, 'compress'));
  const [overwrite, setOverwrite] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState('');
  const [err, setErr] = React.useState('');

  React.useEffect(() => {
    let alive = true;
    setExif(null); setExifErr('');
    api<ExifResult>(`${bucketPath(bucket)}/exif?key=${encodeURIComponent(objectKey)}`)
      .then((r) => { if (alive) setExif(r); })
      .catch((e) => { if (alive) setExifErr(errText(e)); });
    return () => { alive = false; };
  }, [bucket, objectKey]);

  const changeOp = (next: TransformOp) => {
    setOp(next);
    setOutputKey((cur) => (cur === derivedKey(objectKey, op) ? derivedKey(objectKey, next) : cur));
  };

  const submit = async () => {
    const num = (s: string) => (s.trim() === '' ? undefined : Number(s));
    const body: Record<string, unknown> = {
      key: objectKey, op, overwrite,
      output_key: overwrite ? undefined : outputKey.trim(),
    };
    if (op === 'crop') {
      body.x = num(x) ?? 0; body.y = num(y) ?? 0;
      body.width = num(width); body.height = num(height);
      if (!body.width || !body.height) { setErr('裁剪需要填写宽度与高度（像素）'); return; }
    }
    if (op === 'resize') {
      body.width = num(width); body.height = num(height);
      if (!body.width && !body.height) { setErr('缩放至少填写宽度或高度之一（像素）'); return; }
    }
    if (op === 'compress') {
      const q = Number(quality);
      if (!Number.isInteger(q) || q < 1 || q > 100) { setErr('压缩质量须为 1–100 的整数'); return; }
      body.quality = q;
    }
    if (!overwrite && !outputKey.trim()) { setErr('请填写输出 key，或打开覆盖原图'); return; }
    setBusy(true); setErr(''); setMsg('');
    try {
      const r = await api<Record<string, unknown>>(
        `${bucketPath(bucket)}/image-transform`, { method: 'POST', body });
      const out = typeof r?.output_key === 'string' ? r.output_key
        : typeof r?.key === 'string' ? r.key : (overwrite ? objectKey : outputKey.trim());
      const size = typeof r?.size === 'number' ? `（${fmtSize(r.size)}）` : '';
      setMsg(`处理完成，已写入「${out}」${size}`);
      onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const exifEntries = Object.entries(exif?.exif ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '');

  return (
    <div className="space-y-5">
      <section className="space-y-2.5" aria-label="图片信息与 EXIF">
        <p className="flex items-center gap-1.5 text-sm font-medium"><Camera className="size-4" />图片信息 / EXIF</p>
        {exifErr && <p className="text-muted-foreground text-sm leading-relaxed">EXIF 读取失败：{exifErr}</p>}
        {!exif && !exifErr && (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <LoaderCircle className="size-4 animate-spin" />读取 EXIF…
          </p>
        )}
        {exif && (
          <>
            <dl className="space-y-2 text-[15px]">
              <div className="flex gap-3">
                <dt className="text-muted-foreground w-24 shrink-0">格式</dt>
                <dd className="min-w-0 flex-1 break-all">{exif.format || '—'}</dd>
              </div>
              <div className="flex gap-3">
                <dt className="text-muted-foreground w-24 shrink-0">尺寸</dt>
                <dd className="min-w-0 flex-1 tabular-nums">
                  {exif.width && exif.height ? `${fmtNum(exif.width)} × ${fmtNum(exif.height)} px` : '—'}
                </dd>
              </div>
            </dl>
            {exifEntries.length > 0
              ? (
                <dl className="space-y-2 border-t pt-2.5 text-[15px]">
                  {exifEntries.map(([k, v]) => (
                    <div key={k} className="flex gap-3">
                      <dt className="text-muted-foreground w-24 shrink-0 break-all">{k}</dt>
                      <dd className="min-w-0 flex-1 break-all">
                        {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                      </dd>
                    </div>
                  ))}
                </dl>
              )
              : <p className="text-muted-foreground text-sm">该图片没有 EXIF 元数据。</p>}
          </>
        )}
      </section>

      <section className="space-y-3 border-t pt-4" aria-label="图片处理">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          {op === 'crop' ? <Crop className="size-4" /> : <Scaling className="size-4" />}
          裁剪 / 压缩 / 缩放
        </p>
        <Pick id="img-op" label="操作" value={op} onChange={changeOp}
          options={[
            { value: 'compress', label: '压缩（按质量重编码）' },
            { value: 'resize', label: '缩放（改宽高）' },
            { value: 'crop', label: '裁剪（指定区域）' },
          ]} />
        {op === 'crop' && (
          <div className="grid grid-cols-2 gap-3">
            <Field id="img-x" label="左上角 X（px）">
              <Input id="img-x" type="number" min={0} value={x} onChange={(e) => setX(e.target.value)} />
            </Field>
            <Field id="img-y" label="左上角 Y（px）">
              <Input id="img-y" type="number" min={0} value={y} onChange={(e) => setY(e.target.value)} />
            </Field>
            <Field id="img-w" label="裁剪宽度（px）">
              <Input id="img-w" type="number" min={1} value={width} placeholder="如：800"
                onChange={(e) => setWidth(e.target.value)} />
            </Field>
            <Field id="img-h" label="裁剪高度（px）">
              <Input id="img-h" type="number" min={1} value={height} placeholder="如：600"
                onChange={(e) => setHeight(e.target.value)} />
            </Field>
          </div>
        )}
        {op === 'resize' && (
          <div className="grid grid-cols-2 gap-3">
            <Field id="img-rw" label="目标宽度（px）" hint="只填一项时另一项按比例。">
              <Input id="img-rw" type="number" min={1} value={width} placeholder="如：1024"
                onChange={(e) => setWidth(e.target.value)} />
            </Field>
            <Field id="img-rh" label="目标高度（px）">
              <Input id="img-rh" type="number" min={1} value={height} placeholder="可留空"
                onChange={(e) => setHeight(e.target.value)} />
            </Field>
          </div>
        )}
        {op === 'compress' && (
          <Field id="img-q" label="压缩质量（1–100）" hint="数值越小文件越小、画质越低，常用 75–85。">
            <Input id="img-q" type="number" min={1} max={100} value={quality} className="max-w-40"
              onChange={(e) => setQuality(e.target.value)} />
          </Field>
        )}
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] font-medium">
          <Switch checked={overwrite} onCheckedChange={setOverwrite} aria-label="覆盖原图" />
          覆盖原图
          <span className="text-muted-foreground text-sm font-normal">关 = 写入新的输出 key</span>
        </label>
        {!overwrite && (
          <Field id="img-out" label="输出 key">
            <Input id="img-out" value={outputKey} autoComplete="off" spellCheck={false}
              onChange={(e) => setOutputKey(e.target.value)} />
          </Field>
        )}
        {msg && <p role="status" className="flex items-center gap-1.5 text-sm font-medium"><Check className="size-4" />{msg}</p>}
        {err && <p role="alert" className="text-destructive text-sm leading-relaxed">{err}</p>}
        <Button disabled={busy} onClick={submit}>
          {busy && <LoaderCircle className="animate-spin" />}
          {op === 'crop' ? '开始裁剪' : op === 'resize' ? '开始缩放' : '开始压缩'}
        </Button>
      </section>
    </div>
  );
}

// ---------- online text editor ----------

export function TextEditor({ bucket, objectKey, onSaved }: {
  bucket: string; objectKey: string; onSaved: () => void;
}) {
  const [content, setContent] = React.useState('');
  const [savedContent, setSavedContent] = React.useState('');
  const [meta, setMeta] = React.useState<ObjectContent | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState('');
  const [err, setErr] = React.useState('');

  const load = React.useCallback(async () => {
    setLoading(true); setErr(''); setMsg('');
    try {
      const r = await api<ObjectContent>(
        `${bucketPath(bucket)}/content?key=${encodeURIComponent(objectKey)}`);
      setContent(r.content ?? '');
      setSavedContent(r.content ?? '');
      setMeta(r);
    } catch (e) { setErr(errText(e)); } finally { setLoading(false); }
  }, [bucket, objectKey]);
  React.useEffect(() => { load(); }, [load]);

  const bytes = new Blob([content]).size;
  const dirty = content !== savedContent;

  const save = async () => {
    setBusy(true); setErr(''); setMsg('');
    try {
      const r = await api<ObjectContent>(
        `${bucketPath(bucket)}/content?key=${encodeURIComponent(objectKey)}`,
        { method: 'PUT', body: { content } });
      setSavedContent(content);
      if (r && typeof r === 'object') setMeta((m) => ({ ...(m ?? r), ...r, content }));
      setMsg(`已保存（${fmtSize(bytes)}）`);
      onSaved();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  if (loading) {
    return (
      <p className="text-muted-foreground flex items-center gap-2 text-sm">
        <LoaderCircle className="size-4 animate-spin" />加载内容…
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground text-sm leading-relaxed">
        在线编辑文本 / Markdown / JSON，保存后直接覆盖该对象
        {meta?.size != null ? `（原大小 ${fmtSize(meta.size)}）` : ''}
        {meta?.etag ? <>，ETag <span className="font-mono break-all">{meta.etag}</span></> : null}。
        大文件请下载后编辑再上传。
      </p>
      <label htmlFor="obj-editor" className="sr-only">对象内容</label>
      <textarea id="obj-editor" value={content} spellCheck={false}
        onChange={(e) => { setContent(e.target.value); setMsg(''); }}
        className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring/50 min-h-72 w-full rounded-md border px-3 py-2.5 font-mono text-base leading-relaxed outline-none focus-visible:ring-[3px] sm:text-sm" />
      <p className="text-muted-foreground text-sm tabular-nums">
        当前 {fmtNum(content.length)} 字符 · {fmtSize(bytes)}（{fmtNum(bytes)} B）
        {dirty ? ' · 有未保存修改' : ' · 已保存'}
      </p>
      {msg && <p role="status" className="flex items-center gap-1.5 text-sm font-medium"><Check className="size-4" />{msg}</p>}
      {err && <p role="alert" className="text-destructive text-sm leading-relaxed">{err}</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !dirty} onClick={save}>
          {busy && <LoaderCircle className="animate-spin" />}保存内容
        </Button>
        <Button variant="outline" disabled={busy} onClick={load}>
          <RefreshCw />重新加载
        </Button>
      </div>
    </div>
  );
}

// ---------- context menu + shortcut help ----------

export interface ContextMenuItem {
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  onClick: () => void;
}

export function ContextMenu({ x, y, items, onClose }: {
  x: number; y: number; items: ContextMenuItem[]; onClose: () => void;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [pos, setPos] = React.useState({ left: x, top: y });
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    });
  }, [x, y]);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);
  return (
    <div ref={ref} role="menu" aria-label="对象操作菜单"
      className="bg-popover text-popover-foreground fixed z-[60] min-w-52 rounded-lg border p-1.5 shadow-[var(--shadow-pop)]"
      style={{ left: pos.left, top: pos.top }}>
      {items.map((item) => (
        <button key={item.label} type="button" role="menuitem"
          onClick={() => { onClose(); item.onClick(); }}
          className={cn(
            'flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-[15px] font-medium transition-colors [&_svg]:size-4.5 sm:min-h-9',
            item.danger ? 'text-destructive hover:bg-accent' : 'hover:bg-accent hover:text-accent-foreground',
          )}>
          {item.icon}
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
        </button>
      ))}
    </div>
  );
}

export function ShortcutHelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const rows: [string, string][] = [
    ['/', '聚焦搜索框'],
    ['u', '上传文件'],
    ['r', '刷新列表'],
    ['Delete', '删除已选中的对象（先勾选）'],
    ['?', '打开本帮助'],
    ['Esc', '关闭菜单 / 抽屉 / 弹窗'],
  ];
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Keyboard className="size-5" />键盘快捷键</DialogTitle>
          <DialogDescription className="text-[15px] leading-relaxed">
            在对象浏览器中可用；输入框聚焦时不会触发（Esc 除外）。
            对象行可拖到文件夹行移动，右键对象行打开操作菜单，移动端左滑对象行露出删除按钮。
          </DialogDescription>
        </DialogHeader>
        <dl className="space-y-2.5 text-[15px]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-center gap-3">
              <dt className="w-24 shrink-0">
                <kbd className="bg-muted rounded-md border px-2 py-1 font-mono text-sm font-medium">{k}</kbd>
              </dt>
              <dd className="min-w-0 flex-1">{v}</dd>
            </div>
          ))}
        </dl>
        <DialogFooter>
          <Button onClick={onClose}>知道了</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- restore from zip (upload or existing object) ----------

type ConflictPolicy = 'skip' | 'overwrite';
const CONFLICT_OPTIONS: { value: ConflictPolicy; label: string }[] = [
  { value: 'skip', label: '跳过已存在的对象' },
  { value: 'overwrite', label: '覆盖已存在的对象' },
];

const resultLine = (r: RestoreResult) => {
  const errs = Array.isArray(r.errors) ? r.errors.length : (r.errors ?? 0);
  return `还原完成：成功 ${fmtNum(r.restored ?? 0)} 个，跳过 ${fmtNum(r.skipped ?? 0)} 个`
    + `${errs ? `，失败 ${fmtNum(errs)} 个` : ''}`;
};

export function RestoreZipDialog({ bucket, open, onClose, onDone }: {
  bucket: string; open: boolean; onClose: () => void; onDone: (msg: string) => void;
}) {
  const [mode, setMode] = React.useState<'upload' | 'object'>('upload');
  const [file, setFile] = React.useState<File | null>(null);
  const [conflict, setConflict] = React.useState<ConflictPolicy>('skip');
  const [sourceBucket, setSourceBucket] = React.useState(bucket);
  const [sourceKey, setSourceKey] = React.useState('');
  const [buckets, setBuckets] = React.useState<Bucket[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const fileRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!open) return;
    setErr(''); setFile(null); setSourceKey(''); setSourceBucket(bucket);
    api<Bucket[]>('/api/buckets').then(setBuckets).catch(() => setBuckets([]));
  }, [open, bucket]);

  const submit = async () => {
    setBusy(true); setErr('');
    try {
      let r: RestoreResult;
      if (mode === 'upload') {
        if (!file) { setErr('请选择要还原的 zip 文件'); return; }
        const form = new FormData();
        form.append('file', file);
        form.append('conflict', conflict);
        r = await postForm<RestoreResult>(`${bucketPath(bucket)}/restore-zip`, form);
      } else {
        if (!sourceKey.trim()) { setErr('请输入源 zip 对象的 key'); return; }
        r = await api<RestoreResult>(`${bucketPath(bucket)}/restore-from-object`, {
          method: 'POST',
          body: { source_bucket: sourceBucket, source_key: sourceKey.trim(), conflict },
        });
      }
      onDone(resultLine(r));
      onClose();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArchiveRestore className="size-5" />从 zip 还原到本桶
          </DialogTitle>
          <DialogDescription className="text-[15px] leading-relaxed">
            把 zip 里的条目按原路径还原为桶「{bucket}」的对象（整桶备份 zip 可直接用）。
            与已有对象同名时按冲突策略处理。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Pick id="restore-mode" label="zip 来源" value={mode} onChange={setMode}
            options={[
              { value: 'upload', label: '上传 zip 文件' },
              { value: 'object', label: '选择已有的 zip 对象' },
            ]} />
          {mode === 'upload'
            ? (
              <Field id="restore-file" label="zip 文件">
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" onClick={() => fileRef.current?.click()}>
                    <CloudUpload />选择 zip
                  </Button>
                  <span className="text-muted-foreground min-w-0 flex-1 truncate text-sm">
                    {file ? `${file.name}（${fmtSize(file.size)}）` : '尚未选择文件'}
                  </span>
                  <input id="restore-file" ref={fileRef} type="file" accept=".zip,application/zip"
                    className="hidden" aria-label="选择要还原的 zip 文件"
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                </div>
              </Field>
            )
            : (
              <>
                <Pick id="restore-src-bucket" label="源桶" value={sourceBucket}
                  onChange={setSourceBucket}
                  options={(buckets.length ? buckets : [{ name: bucket } as Bucket])
                    .map((b) => ({ value: b.name, label: b.name }))} />
                <Field id="restore-src-key" label="源 zip 对象 key">
                  <Input id="restore-src-key" value={sourceKey} autoComplete="off" spellCheck={false}
                    placeholder="如：backup/2026-12-13.zip"
                    onChange={(e) => setSourceKey(e.target.value)} />
                </Field>
              </>
            )}
          <Pick id="restore-conflict" label="同名冲突策略" value={conflict}
            onChange={setConflict} options={CONFLICT_OPTIONS} />
          {err && <p role="alert" className="text-destructive text-sm leading-relaxed">{err}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
          <Button disabled={busy || (mode === 'upload' ? !file : !sourceKey.trim())} onClick={submit}>
            {busy && <LoaderCircle className="animate-spin" />}开始还原
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- batch jobs (copy / tag / restore-archive) ----------

type BatchKind = 'copy' | 'tag' | 'restore';
const JOB_KIND_LABEL: Record<string, string> = {
  copy: '批量复制', tag: '批量打标签', restore: '批量恢复归档',
};
const jobTerminal = (s: string) => /done|complete|success|fail|error|cancel/i.test(s);
const jobErrorCount = (j: BatchJob) =>
  (Array.isArray(j.errors) ? j.errors.length : (j.errors ?? 0));

function BatchJobLine({ job }: { job: BatchJob }) {
  const total = job.total ?? 0;
  const done = job.done ?? 0;
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const errs = jobErrorCount(job);
  return (
    <div className="bg-card rounded-lg border px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2 text-[15px]">
        <span className="font-medium">{JOB_KIND_LABEL[job.kind] ?? job.kind}</span>
        <Badge variant={/fail|error/i.test(job.status) ? 'destructive' : 'secondary'}>
          {job.status}
        </Badge>
        <span className="text-muted-foreground text-sm tabular-nums">
          #{job.id}{job.bucket ? ` · ${job.bucket}` : ''}
          {job.created_at ? ` · ${fmtDate(job.created_at)}` : ''}
        </span>
      </div>
      {total > 0 && (
        <>
          <Progress value={pct} className="mt-2" />
          <p className="text-muted-foreground mt-1 text-sm tabular-nums">
            {fmtNum(done)}/{fmtNum(total)}（{pct}%）
            {errs ? ` · 失败 ${fmtNum(errs)} 个` : ''}
          </p>
        </>
      )}
      {job.message && <p className="text-muted-foreground mt-1 text-sm leading-relaxed">{job.message}</p>}
    </div>
  );
}

export function BatchJobsDialog({ bucket, keys, open, onClose, onCreated }: {
  bucket: string; keys: string[]; open: boolean;
  onClose: () => void; onCreated: (msg: string) => void;
}) {
  const [kind, setKind] = React.useState<BatchKind>('copy');
  const [targetBucket, setTargetBucket] = React.useState(bucket);
  const [targetPrefix, setTargetPrefix] = React.useState('');
  const [tagsText, setTagsText] = React.useState('');
  const [restoreDays, setRestoreDays] = React.useState('7');
  const [buckets, setBuckets] = React.useState<Bucket[]>([]);
  const [jobs, setJobs] = React.useState<BatchJob[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');

  const loadJobs = React.useCallback(async () => {
    try {
      const d = await api<BatchJob[] | { items: BatchJob[] }>('/api/batch-jobs');
      setJobs(Array.isArray(d) ? d : (d.items ?? []));
    } catch { /* list is best-effort; create errors surface separately */ }
  }, []);

  React.useEffect(() => {
    if (!open) return;
    setErr('');
    api<Bucket[]>('/api/buckets').then(setBuckets).catch(() => setBuckets([]));
    loadJobs();
  }, [open, loadJobs]);

  // Poll while any job is still running.
  const hasRunning = jobs.some((j) => !jobTerminal(j.status));
  React.useEffect(() => {
    if (!open || !hasRunning) return;
    const t = window.setInterval(loadJobs, 3000);
    return () => window.clearInterval(t);
  }, [open, hasRunning, loadJobs]);

  const submit = async () => {
    if (!keys.length) { setErr('先在列表中勾选要批量操作的对象'); return; }
    const body: Record<string, unknown> = { kind, bucket, keys };
    if (kind === 'copy') {
      body.target_bucket = targetBucket;
      body.target_prefix = targetPrefix.trim();
    } else if (kind === 'tag') {
      const tags: Record<string, string> = {};
      for (const line of tagsText.split('\n')) {
        const eq = line.indexOf('=');
        if (eq > 0) tags[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
      }
      if (!Object.keys(tags).length) { setErr('请按「键=值」每行一条填写标签'); return; }
      body.tags = tags;
    } else {
      const days = Number.parseInt(restoreDays, 10);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        setErr('解冻有效期须为 1–365 天');
        return;
      }
      body.restore_days = days;
    }
    setBusy(true); setErr('');
    try {
      const job = await api<BatchJob>('/api/batch-jobs', { method: 'POST', body });
      onCreated(`已创建${JOB_KIND_LABEL[kind]}任务 #${job.id}（${keys.length} 个对象），进度见任务列表`);
      await loadJobs();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ListChecks className="size-5" />批量操作
          </DialogTitle>
          <DialogDescription className="text-[15px] leading-relaxed">
            对已选中的 {keys.length} 个对象创建后台批量任务，任务进度在下方列表中刷新。
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[70dvh] space-y-3 overflow-y-auto pr-0.5">
          <Pick id="batch-kind" label="操作类型" value={kind} onChange={setKind}
            options={[
              { value: 'copy', label: '批量复制到目标桶 / 前缀' },
              { value: 'tag', label: '批量打标签' },
              { value: 'restore', label: '批量恢复归档（解冻）' },
            ]} />
          {kind === 'copy' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Pick id="batch-target-bucket" label="目标桶" value={targetBucket}
                onChange={setTargetBucket}
                options={(buckets.length ? buckets : [{ name: bucket } as Bucket])
                  .map((b) => ({ value: b.name, label: b.name }))} />
              <Field id="batch-target-prefix" label="目标前缀（可空）" hint="对象保留原 key，拼在该前缀之后。">
                <Input id="batch-target-prefix" value={targetPrefix} autoComplete="off"
                  spellCheck={false} placeholder="如：archive/"
                  onChange={(e) => setTargetPrefix(e.target.value)} />
              </Field>
            </div>
          )}
          {kind === 'tag' && (
            <Field id="batch-tags" label="标签（键=值，每行一条）">
              <textarea id="batch-tags" value={tagsText} spellCheck={false}
                placeholder={'project=vaultine\nenv=prod'}
                onChange={(e) => setTagsText(e.target.value)}
                className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring/50 min-h-24 w-full rounded-md border px-3 py-2.5 font-mono text-base leading-relaxed outline-none focus-visible:ring-[3px] sm:text-sm" />
            </Field>
          )}
          {kind === 'restore' && (
            <Field id="batch-restore-days" label="解冻有效期（天）"
              hint="归档对象解冻后在有效期内可正常下载。">
              <Input id="batch-restore-days" type="number" min={1} max={365} value={restoreDays}
                className="max-w-40" onChange={(e) => setRestoreDays(e.target.value)} />
            </Field>
          )}
          {err && <p role="alert" className="text-destructive text-sm leading-relaxed">{err}</p>}
          <Button disabled={busy || !keys.length} onClick={submit}>
            {busy && <LoaderCircle className="animate-spin" />}创建批量任务
          </Button>

          <div className="space-y-2 border-t pt-3">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-sm font-medium">任务进度</p>
              <Button variant="outline" size="sm" onClick={loadJobs}>
                <RefreshCw />刷新
              </Button>
            </div>
            {jobs.length === 0
              ? <p className="text-muted-foreground text-sm">暂无批量任务。</p>
              : jobs.slice(0, 10).map((j) => <BatchJobLine key={String(j.id)} job={j} />)}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>关闭</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- admin ops cards (system settings page) ----------

interface AdminExtrasSettings {
  recycle_retention_days?: number;
  integrity_interval_hours?: number;
  external_backup_endpoint?: string;
  external_backup_bucket?: string;
  external_backup_access_key?: string;
  external_backup_prefix?: string;
  external_backup_interval_hours?: number;
  external_backup_has_secret?: boolean;
}

function fmtUptime(secs?: number): string {
  if (secs == null || !Number.isFinite(secs)) return '—';
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 小时`;
  if (h > 0) return `${h} 小时 ${m} 分`;
  return `${m} 分 ${Math.floor(secs % 60)} 秒`;
}

const okBadge = (v: boolean | string | undefined, label: string) => {
  const ok = v === true || (typeof v === 'string' && /ok|up|healthy|connected/i.test(v));
  const known = v !== undefined && v !== null && v !== '';
  return (
    <Badge variant={known && !ok ? 'destructive' : 'secondary'}>
      {label}：{known ? (typeof v === 'string' ? v : ok ? '正常' : '异常') : '未知'}
    </Badge>
  );
};

function AdminCard({ icon, title, desc, children }: {
  icon: React.ReactNode; title: string; desc: string; children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <span className="[&_svg]:size-4.5">{icon}</span>{title}
        </CardTitle>
        <CardDescription className="text-[15px] leading-relaxed">{desc}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">{children}</CardContent>
    </Card>
  );
}

export function AdminExtras() {
  const [busy, setBusy] = React.useState('');
  const [msg, setMsg] = React.useState<Record<string, string>>({});
  const note = (group: string, text: string) =>
    setMsg((m) => ({ ...m, [group]: text }));
  const groupNote = (group: string) => msg[group]
    ? (
      <p role="status" className={cn('flex items-start gap-1.5 text-sm leading-relaxed',
        /失败|错误/.test(msg[group]) && 'text-destructive')}>
        {!/失败|错误/.test(msg[group]) && <Check className="mt-0.5 size-4 shrink-0" />}
        <span className="min-w-0 break-all">{msg[group]}</span>
      </p>
    )
    : null;
  const run = async (group: string, fn: () => Promise<string>) => {
    setBusy(group); note(group, '');
    try { note(group, await fn()); }
    catch (e) { note(group, `失败：${errText(e)}`); }
    finally { setBusy(''); }
  };

  // settings-backed fields (recycle / integrity / external backup)
  const [recycleDays, setRecycleDays] = React.useState('30');
  const [integrityHours, setIntegrityHours] = React.useState('24');
  const [extEndpoint, setExtEndpoint] = React.useState('');
  const [extBucket, setExtBucket] = React.useState('');
  const [extAccessKey, setExtAccessKey] = React.useState('');
  const [extSecret, setExtSecret] = React.useState('');
  const [extHasSecret, setExtHasSecret] = React.useState(false);
  const [extPrefix, setExtPrefix] = React.useState('');
  const [extInterval, setExtInterval] = React.useState('24');
  const applyExtras = React.useCallback((d: AdminExtrasSettings) => {
    setRecycleDays(String(d.recycle_retention_days ?? 30));
    setIntegrityHours(String(d.integrity_interval_hours ?? 24));
    setExtEndpoint(d.external_backup_endpoint ?? '');
    setExtBucket(d.external_backup_bucket ?? '');
    setExtAccessKey(d.external_backup_access_key ?? '');
    setExtPrefix(d.external_backup_prefix ?? '');
    setExtInterval(String(d.external_backup_interval_hours ?? 24));
    setExtHasSecret(!!d.external_backup_has_secret);
    setExtSecret('');
  }, []);
  React.useEffect(() => {
    api<AdminExtrasSettings>('/api/admin/settings').then(applyExtras).catch(() => {});
  }, [applyExtras]);
  const saveSettings = (group: string, body: Record<string, unknown>, ok: string) =>
    run(group, async () => {
      const d = await api<AdminExtrasSettings>('/api/admin/settings', { method: 'PUT', body });
      if (d && typeof d === 'object') applyExtras(d);
      return ok;
    });

  // health / integrity report / sse / queue / logs / update
  const [health, setHealth] = React.useState<HealthDetail | null>(null);
  const [healthErr, setHealthErr] = React.useState('');
  const loadHealth = React.useCallback(async () => {
    setHealthErr('');
    try { setHealth(await api<HealthDetail>('/api/admin/health-detail')); }
    catch (e) { setHealthErr(errText(e)); }
  }, []);
  const [report, setReport] = React.useState<IntegrityReport | null>(null);
  const [cleanOrphans, setCleanOrphans] = React.useState(false);
  const loadReport = React.useCallback(async () => {
    try { setReport(await api<IntegrityReport>('/api/admin/integrity')); }
    catch { /* no report yet */ }
  }, []);
  const [sse, setSse] = React.useState<SseStatus | null>(null);
  const loadSse = React.useCallback(async () => {
    try { setSse(await api<SseStatus>('/api/admin/sse/status')); }
    catch { /* status best-effort */ }
  }, []);
  const [queue, setQueue] = React.useState<NotificationQueueItem[]>([]);
  const [queueErr, setQueueErr] = React.useState('');
  const loadQueue = React.useCallback(async () => {
    setQueueErr('');
    try {
      const d = await api<NotificationQueueItem[] | { items: NotificationQueueItem[] }>(
        '/api/admin/notification-queue');
      setQueue(Array.isArray(d) ? d : (d.items ?? []));
    } catch (e) { setQueueErr(errText(e)); }
  }, []);
  const [logLevel, setLogLevel] = React.useState('');
  const [logs, setLogs] = React.useState<LogLine[] | null>(null);
  const loadLogs = React.useCallback(async (level: string) => {
    const qs = new URLSearchParams({ limit: '200' });
    if (level) qs.set('level', level);
    const d = await api<LogLine[] | { items: LogLine[] }>(`/api/admin/logs?${qs}`);
    setLogs(Array.isArray(d) ? d : (d.items ?? []));
  }, []);
  const [update, setUpdate] = React.useState<UpdateCheck | null>(null);
  const [confirm, setConfirm] = React.useState<'rotate' | 'export' | null>(null);
  const [exportedKey, setExportedKey] = React.useState('');
  const [exportWarning, setExportWarning] = React.useState('');

  React.useEffect(() => {
    loadHealth(); loadReport(); loadSse(); loadQueue();
    loadLogs('').catch(() => setLogs([]));
  }, [loadHealth, loadReport, loadSse, loadQueue, loadLogs]);

  // Poll SSE rotation progress.
  React.useEffect(() => {
    if (!sse?.rotating) return;
    const t = window.setInterval(loadSse, 3000);
    return () => window.clearInterval(t);
  }, [sse?.rotating, loadSse]);

  const diskPct = health?.disk_pct != null
    ? Math.max(0, Math.min(100, health.disk_pct))
    : health?.disk_total && health?.disk_free != null
      ? Math.round((1 - health.disk_free / health.disk_total) * 100)
      : null;

  return (
    <>
      <AdminCard icon={<HeartPulse />} title="健康检查"
        desc="数据库、缓存、数据盘与服务运行状态，打开本页时自动刷新一次。">
        {healthErr && <p role="alert" className="text-destructive text-sm">健康检查失败：{healthErr}</p>}
        {!health && !healthErr && (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <LoaderCircle className="size-4 animate-spin" />检查中…
          </p>
        )}
        {health && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {okBadge(health.pg, 'PostgreSQL')}
              {okBadge(health.redis, 'Redis')}
              {health.version && <Badge variant="outline">版本 {health.version}</Badge>}
              <Badge variant="outline">已运行 {fmtUptime(health.uptime_secs)}</Badge>
            </div>
            <div className="space-y-1.5">
              <p className="text-sm tabular-nums">
                数据盘 {diskPct != null ? `已用 ${diskPct}%` : ''}
                {health.disk_total != null && health.disk_free != null
                  ? `（可用 ${fmtSize(health.disk_free)} / 共 ${fmtSize(health.disk_total)}）`
                  : ''}
              </p>
              {diskPct != null && <Progress value={diskPct} />}
            </div>
            <p className="text-muted-foreground text-sm tabular-nums">
              {fmtNum(health.buckets ?? 0)} 个桶 · {fmtNum(health.objects ?? 0)} 个对象
              {' · '}共 {fmtSize(health.total_bytes ?? 0)}
            </p>
          </div>
        )}
        <Button variant="outline" onClick={loadHealth}><RefreshCw />刷新健康状态</Button>
      </AdminCard>

      <AdminCard icon={<Timer />} title="回收站与数据巡检"
        desc="回收站保留到期后自动彻底删除；巡检核对数据库记录与磁盘文件（缺失 / 大小 / ETag 不一致与孤儿文件），间隔填 0 = 关闭自动巡检。">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="recycle-days" label="回收站保留天数">
            <Input id="recycle-days" type="number" min={0} step={1} value={recycleDays}
              onChange={(e) => setRecycleDays(e.target.value)} />
          </Field>
          <Field id="integrity-hours" label="巡检间隔（小时）">
            <Input id="integrity-hours" type="number" min={0} step={1} value={integrityHours}
              onChange={(e) => setIntegrityHours(e.target.value)} />
          </Field>
        </div>
        {groupNote('recycle')}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy === 'recycle'} onClick={() => {
            const days = Number.parseInt(recycleDays, 10);
            const hours = Number.parseInt(integrityHours, 10);
            if (![days, hours].every((n) => Number.isInteger(n) && n >= 0)) {
              note('recycle', '保存失败：保留天数与巡检间隔须为 ≥0 的整数');
              return;
            }
            saveSettings('recycle', {
              recycle_retention_days: days,
              integrity_interval_hours: hours,
            }, `已保存：回收站保留 ${days} 天，${hours > 0 ? `每 ${hours} 小时巡检` : '自动巡检已关闭'}`);
          }}>
            {busy === 'recycle' && <LoaderCircle className="animate-spin" />}保存
          </Button>
          <Button variant="outline" disabled={busy === 'recycle-clean'} onClick={() =>
            run('recycle-clean', async () => {
              const r = await api<{ cleaned: number }>('/api/admin/recycle/cleanup', { method: 'POST' });
              return `回收站清理完成，彻底删除 ${fmtNum(r.cleaned ?? 0)} 个过期对象`;
            })}>
            {busy === 'recycle-clean' ? <LoaderCircle className="animate-spin" /> : <Play />}
            立即清理回收站
          </Button>
        </div>
        {groupNote('recycle-clean')}
        <div className="space-y-2.5 border-t pt-3">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] font-medium">
            <Switch checked={cleanOrphans} onCheckedChange={setCleanOrphans}
              aria-label="巡检时清理孤儿文件" />
            巡检时清理孤儿文件
            <span className="text-muted-foreground text-sm font-normal">磁盘上有、数据库无记录的文件</span>
          </label>
          {report && (
            <div className="bg-muted/60 space-y-1 rounded-md border px-3.5 py-3 text-sm leading-relaxed tabular-nums">
              <p>
                最近巡检{report.ran_at ? `（${fmtDate(report.ran_at)}）` : ''}：
                检查 {fmtNum(report.checked ?? 0)} 个对象，
                缺失 {fmtNum(report.missing ?? 0)}，
                大小不一致 {fmtNum(report.size_mismatch ?? 0)}，
                ETag 不一致 {fmtNum(report.etag_mismatch ?? 0)}，
                孤儿文件 {fmtNum(report.orphans?.length ?? 0)} 个
                {report.orphans_cleaned ? `，已清理 ${fmtNum(report.orphans_cleaned)} 个` : ''}。
              </p>
              {(report.orphans ?? []).slice(0, 10).map((o) => (
                <p key={o} className="font-mono break-all">{o}</p>
              ))}
              {(report.orphans?.length ?? 0) > 10 && (
                <p>…等共 {fmtNum(report.orphans!.length)} 个孤儿文件</p>
              )}
            </div>
          )}
          {groupNote('integrity')}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={busy === 'integrity'} onClick={() =>
              run('integrity', async () => {
                const r = await api<IntegrityReport>('/api/admin/integrity/run', {
                  method: 'POST', body: { clean_orphans: cleanOrphans },
                });
                if (r && typeof r === 'object' && 'checked' in r) setReport(r);
                else await loadReport();
                return '巡检完成，报告见上方';
              })}>
              {busy === 'integrity' ? <LoaderCircle className="animate-spin" /> : <Activity />}
              立即巡检
            </Button>
            <Button variant="ghost" onClick={loadReport}><RefreshCw />刷新报告</Button>
          </div>
        </div>
      </AdminCard>

      <AdminCard icon={<DatabaseBackup />} title="外部备份（S3）"
        desc="把数据增量备份到外部 S3 兼容存储（另一台服务器 / 云对象存储）。Secret 只写入不回显；间隔填 0 = 关闭自动备份。">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="ext-endpoint" label="Endpoint">
            <Input id="ext-endpoint" value={extEndpoint} autoComplete="off" spellCheck={false}
              placeholder="https://s3.example.com"
              onChange={(e) => setExtEndpoint(e.target.value)} />
          </Field>
          <Field id="ext-bucket" label="目标桶">
            <Input id="ext-bucket" value={extBucket} autoComplete="off" spellCheck={false}
              placeholder="如：vaultine-backup"
              onChange={(e) => setExtBucket(e.target.value)} />
          </Field>
          <Field id="ext-access-key" label="Access Key">
            <Input id="ext-access-key" value={extAccessKey} autoComplete="off" spellCheck={false}
              onChange={(e) => setExtAccessKey(e.target.value)} />
          </Field>
          <Field id="ext-secret" label="Secret Key"
            hint={extHasSecret ? '服务端已保存 Secret，不会回显；留空不修改。' : '服务端尚未保存 Secret。'}>
            <Input id="ext-secret" type="password" value={extSecret}
              autoComplete="new-password"
              placeholder={extHasSecret ? '已设置（留空不修改）' : '尚未设置'}
              onChange={(e) => setExtSecret(e.target.value)} />
          </Field>
          <Field id="ext-prefix" label="前缀（可空）">
            <Input id="ext-prefix" value={extPrefix} autoComplete="off" spellCheck={false}
              placeholder="如：vaultine/"
              onChange={(e) => setExtPrefix(e.target.value)} />
          </Field>
          <Field id="ext-interval" label="备份间隔（小时）">
            <Input id="ext-interval" type="number" min={0} step={1} value={extInterval}
              onChange={(e) => setExtInterval(e.target.value)} />
          </Field>
        </div>
        {groupNote('external')}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy === 'external'} onClick={() => {
            const interval = Number.parseInt(extInterval, 10);
            if (!Number.isInteger(interval) || interval < 0) {
              note('external', '保存失败：备份间隔须为 ≥0 的整数小时');
              return;
            }
            const body: Record<string, unknown> = {
              external_backup_endpoint: extEndpoint.trim(),
              external_backup_bucket: extBucket.trim(),
              external_backup_access_key: extAccessKey.trim(),
              external_backup_prefix: extPrefix.trim(),
              external_backup_interval_hours: interval,
            };
            if (extSecret) body.external_backup_secret = extSecret;
            saveSettings('external', body,
              interval > 0 && extEndpoint.trim()
                ? `外部备份已保存：每 ${interval} 小时备份到 ${extBucket.trim() || '目标桶'}`
                : '外部备份配置已保存（自动备份未启用）');
          }}>
            {busy === 'external' && <LoaderCircle className="animate-spin" />}保存外部备份配置
          </Button>
          <Button variant="outline" disabled={busy === 'external-run'} onClick={() =>
            run('external-run', async () => {
              const r = await api<{ uploaded: number; skipped: number; errors: unknown[] | number }>(
                '/api/admin/backup/external/run', { method: 'POST' });
              const errs = Array.isArray(r.errors) ? r.errors.length : (r.errors ?? 0);
              return `外部备份完成：上传 ${fmtNum(r.uploaded ?? 0)} 个，跳过 ${fmtNum(r.skipped ?? 0)} 个`
                + `${errs ? `，失败 ${fmtNum(errs)} 个` : ''}`;
            })}>
            {busy === 'external-run' ? <LoaderCircle className="animate-spin" /> : <CloudUpload />}
            立即外部备份
          </Button>
        </div>
        {groupNote('external-run')}
      </AdminCard>

      <AdminCard icon={<ShieldCheck />} title="SSE 加密密钥"
        desc="桶加密（SSE AES-256-GCM）的主密钥保存在服务端数据库。轮换会用新密钥重新加密全部已加密对象；导出密钥可用于灾难恢复，务必离线妥善保管。">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary">
            {sse?.has_key ? '密钥已就绪' : '尚无密钥（启用桶加密后生成）'}
          </Badge>
          {sse?.rotating && (
            <Badge variant="outline">
              轮换中 {fmtNum(sse.done ?? 0)}/{fmtNum(sse.total ?? 0)}
            </Badge>
          )}
        </div>
        {sse?.rotating && (sse.total ?? 0) > 0 && (
          <Progress value={Math.min(100, Math.round(((sse.done ?? 0) / sse.total!) * 100))} />
        )}
        {exportedKey && (
          <div className="space-y-2">
            {exportWarning && (
              <p role="alert" className="text-destructive flex items-start gap-1.5 text-sm leading-relaxed">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />{exportWarning}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Input readOnly value={exportedKey} aria-label="SSE 主密钥"
                onFocus={(e) => e.target.select()}
                className="h-11 min-w-0 flex-1 font-mono text-base sm:h-9 sm:text-sm" />
              <MiniCopy text={exportedKey} label="复制密钥" />
              <Button variant="ghost" size="icon" aria-label="隐藏密钥"
                onClick={() => { setExportedKey(''); setExportWarning(''); }}><X /></Button>
            </div>
          </div>
        )}
        {groupNote('sse')}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy === 'sse' || !!sse?.rotating}
            onClick={() => setConfirm('rotate')}>
            <RotateCcw />轮换密钥
          </Button>
          <Button variant="outline" disabled={busy === 'sse'} onClick={() => setConfirm('export')}>
            <Download />导出密钥
          </Button>
          <Button variant="ghost" onClick={loadSse}><RefreshCw />刷新状态</Button>
        </div>
      </AdminCard>

      <AdminCard icon={<BellRing />} title="通知队列"
        desc="事件通知（Webhook）发送失败后进入队列重试；可在这里查看积压并手动重试。">
        {queueErr && <p role="alert" className="text-destructive text-sm">队列加载失败：{queueErr}</p>}
        {!queueErr && queue.length === 0 && (
          <p className="text-muted-foreground text-[15px]">队列为空，没有待重试的通知。</p>
        )}
        {queue.slice(0, 20).map((item) => (
          <div key={String(item.id)} className="bg-card flex flex-wrap items-center gap-3 rounded-lg border px-3.5 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-medium break-all">
                {item.event ?? '通知'}{item.bucket ? ` · ${item.bucket}` : ''}
                {item.key ? `/${item.key}` : ''}
              </p>
              <p className="text-muted-foreground text-sm leading-relaxed break-all">
                {item.url ?? ''}
                {item.attempts != null ? ` · 已尝试 ${item.attempts} 次` : ''}
                {item.status ? ` · ${item.status}` : ''}
                {item.last_error ? ` · ${item.last_error}` : ''}
              </p>
            </div>
            <Button variant="outline" size="sm" disabled={busy === 'queue'}
              onClick={() => run('queue', async () => {
                await api(`/api/admin/notification-queue/${encodeURIComponent(String(item.id))}/retry`,
                  { method: 'POST' });
                await loadQueue();
                return `通知 #${item.id} 已重新投递`;
              })}>
              {busy === 'queue'
                ? <LoaderCircle className="animate-spin" /> : <RotateCcw />}
              重试
            </Button>
          </div>
        ))}
        {groupNote('queue')}
        <Button variant="outline" onClick={loadQueue}><RefreshCw />刷新队列</Button>
      </AdminCard>

      <AdminCard icon={<Terminal />} title="服务日志"
        desc="最近的服务运行日志，可按级别过滤。">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-44">
            <Pick id="log-level" label="级别" value={logLevel}
              onChange={(v) => {
                setLogLevel(v);
                loadLogs(v).catch((e) => note('logs', `失败：${errText(e)}`));
              }}
              options={[
                { value: '', label: '全部级别' },
                { value: 'error', label: 'error' },
                { value: 'warn', label: 'warn' },
                { value: 'info', label: 'info' },
                { value: 'debug', label: 'debug' },
              ]} />
          </div>
          <Button variant="outline" onClick={() =>
            loadLogs(logLevel).catch((e) => note('logs', `失败：${errText(e)}`))}>
            <RefreshCw />刷新日志
          </Button>
        </div>
        {groupNote('logs')}
        {logs === null
          ? (
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <LoaderCircle className="size-4 animate-spin" />加载日志…
            </p>
          )
          : logs.length === 0
            ? <p className="text-muted-foreground text-[15px]">暂无符合条件的日志。</p>
            : (
              <div className="bg-muted/60 max-h-96 space-y-1 overflow-auto rounded-md border px-3.5 py-3 font-mono text-sm leading-relaxed">
                {logs.map((l, i) => (
                  <p key={i} className="break-all">
                    <span className="text-muted-foreground">{fmtDate(l.ts)}</span>{' '}
                    <span className={cn('font-semibold uppercase',
                      /error/i.test(l.level) && 'text-destructive')}>{l.level}</span>{' '}
                    {l.message}
                  </p>
                ))}
              </div>
            )}
      </AdminCard>

      <AdminCard icon={<CircleArrowUp />} title="更新检查"
        desc="检查 GitHub 上是否有新版本。更新需在服务器上拉取代码并重新部署，本页只做检查。">
        {update && (
          <div className="space-y-1.5 text-[15px] leading-relaxed">
            {update.error
              ? <p role="alert" className="text-destructive text-sm">检查失败：{update.error}</p>
              : (
                <>
                  <p>
                    当前版本 {update.current_version || '—'}
                    {update.update_available
                      ? <>，<strong>有可用更新</strong>
                        {update.latest_sha ? `（${update.latest_sha.slice(0, 12)}` : ''}
                        {update.latest_date ? ` · ${fmtDate(update.latest_date)}` : ''}
                        {update.latest_sha ? '）' : ''}</>
                      : '，已是最新版本。'}
                  </p>
                  {update.html_url && (
                    <p>
                      <a href={update.html_url} target="_blank" rel="noreferrer"
                        className="font-medium underline underline-offset-4">
                        查看发布说明
                      </a>
                    </p>
                  )}
                </>
              )}
          </div>
        )}
        {groupNote('update')}
        <Button variant="outline" disabled={busy === 'update'} onClick={() =>
          run('update', async () => {
            setUpdate(await api<UpdateCheck>('/api/admin/update-check'));
            return '更新检查完成';
          })}>
          {busy === 'update' ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
          检查更新
        </Button>
      </AdminCard>

      <Dialog open={!!confirm} onOpenChange={(o) => !o && busy !== 'sse' && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirm === 'rotate' ? '轮换 SSE 密钥？' : '导出 SSE 主密钥？'}</DialogTitle>
            <DialogDescription className="text-[15px] leading-relaxed">
              {confirm === 'rotate'
                ? '将生成新主密钥并重新加密全部已加密对象，期间请勿重启服务。轮换完成后旧密钥失效，请重新导出并离线保管新密钥。'
                : '主密钥可解密全部 SSE 加密对象，泄露等于数据泄露。只在需要离线备份 / 灾难恢复时导出，导出后请立即存入密码管理器或离线介质，不要截图或发送到聊天工具。'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy === 'sse'} onClick={() => setConfirm(null)}>
              取消
            </Button>
            <Button variant={confirm === 'export' ? 'destructive' : 'default'}
              disabled={busy === 'sse'}
              onClick={() => {
                const action = confirm;
                setConfirm(null);
                run('sse', async () => {
                  if (action === 'rotate') {
                    await api('/api/admin/sse/rotate', { method: 'POST' });
                    await loadSse();
                    return '密钥轮换已启动，进度见上方状态';
                  }
                  const r = await api<{ key: string; warning?: string }>('/api/admin/sse/export-key');
                  setExportedKey(r.key ?? '');
                  setExportWarning(r.warning
                    ?? '这是 SSE 主密钥，可解密全部加密对象，请离线妥善保管，切勿外传。');
                  return '密钥已导出，请立即离线保管，保管后点 × 隐藏';
                });
              }}>
              {confirm === 'rotate' ? '开始轮换' : '我了解风险，导出'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
