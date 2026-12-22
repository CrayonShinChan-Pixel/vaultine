import * as React from "react"
import { format } from "date-fns"
import { zhCN } from "date-fns/locale"
import { CalendarIcon } from "lucide-react"

import { FormSelect } from "@/components/design"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

const HOURS = Array.from({ length: 24 }, (_, i) => ({ value: String(i).padStart(2, "0"), label: String(i).padStart(2, "0") }))
const MINUTES = Array.from({ length: 60 }, (_, i) => ({ value: String(i).padStart(2, "0"), label: String(i).padStart(2, "0") }))

const triggerClass =
  "h-10 w-full justify-start gap-2 rounded-[10px] border border-[var(--line)] bg-[var(--surface-2)] px-2.5 text-left text-[12.5px] font-normal text-[var(--ink)] shadow-none hover:border-[var(--line-strong)] hover:bg-[var(--surface-3)] focus-visible:border-[var(--brand)] focus-visible:ring-3 focus-visible:ring-[var(--brand-ring)] md:h-9"

const popoverClass =
  "z-[60] w-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-0 shadow-[var(--shadow-soft)] ring-0"

function parseDateValue(value: string): Date | undefined {
  if (!value) return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (!match) return undefined
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? undefined : date
}

function triggerLabel(date: Date | undefined, placeholder: string, kind: "date" | "datetime") {
  if (!date) return <span className="text-[var(--ink-3)]">{placeholder}</span>
  const text = kind === "datetime" ? format(date, "yyyy-MM-dd HH:mm") : format(date, "yyyy-MM-dd")
  return <span className="font-num truncate">{text}</span>
}

interface BasePickerProps {
  label?: React.ReactNode
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  description?: React.ReactNode
  wrapperClassName?: string
  triggerClassName?: string
  ariaLabel?: string
}

function PickerShell({
  label,
  value,
  onChange,
  placeholder = "选择日期",
  disabled,
  description,
  wrapperClassName,
  triggerClassName,
  ariaLabel,
  kind,
  open,
  setOpen,
  children,
}: BasePickerProps & {
  kind: "date" | "datetime"
  open: boolean
  setOpen: (open: boolean) => void
  children: React.ReactNode
}) {
  const id = React.useId()
  const date = parseDateValue(value)
  return (
    <div className={cn("flex flex-col gap-1.5", label ? "w-full" : "w-auto", wrapperClassName)}>
      {label ? (
        <Label htmlFor={id} className="text-[12px] font-medium text-[var(--ink-2)]">
          {label}
        </Label>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          disabled={disabled}
          render={
            <Button
              id={id}
              type="button"
              variant="outline"
              aria-label={ariaLabel}
              disabled={disabled}
              className={cn(triggerClass, triggerClassName)}
            />
          }
        >
          <CalendarIcon className="size-3.5 shrink-0 text-[var(--ink-3)]" />
          {triggerLabel(date, placeholder, kind)}
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={6} className={popoverClass}>
          {children}
          {value ? (
            <div className="border-t border-[var(--line)] p-2">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-7 w-full justify-center rounded-lg text-[11px] text-[var(--ink-3)]"
                onClick={() => {
                  onChange("")
                  setOpen(false)
                }}
              >
                清除
              </Button>
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
      {description ? <p className="text-[10.5px] leading-4 text-[var(--ink-3)]">{description}</p> : null}
    </div>
  )
}

export function DatePicker(props: BasePickerProps) {
  const { value, onChange } = props
  const [open, setOpen] = React.useState(false)
  const date = parseDateValue(value)
  return (
    <PickerShell {...props} kind="date" open={open} setOpen={setOpen}>
      <Calendar
        mode="single"
        selected={date}
        defaultMonth={date}
        startMonth={new Date(2000, 0)}
        endMonth={new Date(2100, 11)}
        captionLayout="dropdown"
        locale={zhCN}
        onSelect={(next) => {
          onChange(next ? format(next, "yyyy-MM-dd") : "")
          setOpen(false)
        }}
      />
    </PickerShell>
  )
}

export function DateTimePicker(props: BasePickerProps) {
  const { value, onChange } = props
  const [open, setOpen] = React.useState(false)
  const date = parseDateValue(value)
  const timeMatch = /T(\d{2}):(\d{2})/.exec(value)
  const hour = timeMatch?.[1] ?? "00"
  const minute = timeMatch?.[2] ?? "00"

  const setDate = (next: Date | undefined) => {
    if (!next) {
      onChange("")
      return
    }
    onChange(`${format(next, "yyyy-MM-dd")}T${hour}:${minute}`)
  }
  const setTime = (h: string, m: string) => {
    if (!date) return
    onChange(`${format(date, "yyyy-MM-dd")}T${h}:${m}`)
  }

  return (
    <PickerShell {...props} kind="datetime" open={open} setOpen={setOpen}>
      <Calendar
        mode="single"
        selected={date}
        defaultMonth={date}
        startMonth={new Date(2000, 0)}
        endMonth={new Date(2100, 11)}
        captionLayout="dropdown"
        locale={zhCN}
        onSelect={setDate}
      />
      <div className="flex items-end gap-2 border-t border-[var(--line)] p-2.5">
        <div className="flex flex-col gap-1">
          <span className="text-[10px] text-[var(--ink-3)]">小时</span>
          <FormSelect
            className="w-[72px]"
            value={hour}
            onChange={(v) => setTime(v, minute)}
            options={HOURS}
            disabled={props.disabled || !date}
          />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[10px] text-[var(--ink-3)]">分钟</span>
          <FormSelect
            className="w-[72px]"
            value={minute}
            onChange={(v) => setTime(hour, v)}
            options={MINUTES}
            disabled={props.disabled || !date}
          />
        </div>
        <Button
          type="button"
          size="sm"
          className="ml-auto h-9 rounded-[10px] px-3 text-[11.5px]"
          onClick={() => setOpen(false)}
        >
          完成
        </Button>
      </div>
    </PickerShell>
  )
}
