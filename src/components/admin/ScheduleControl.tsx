"use client";

import { useActionState, useRef, useState } from "react";
import { scheduleContentItem } from "@/lib/actions/contentCalendar";
import { initialRoutineState } from "@/lib/actions/routineState";

/**
 * Set / clear a content item's publish date (Month view). Three modes:
 *   • "input"  — a date picker that auto-submits on change; used in the
 *     unscheduled-drafts panel.
 *   • "move"   — a calendar button on a calendar-cell chip that opens the
 *     native date picker in one tap and reschedules on pick. This is the
 *     touch (and keyboard) equivalent of dragging the chip to another cell,
 *     since HTML5 drag-and-drop doesn't fire on touch screens.
 *   • "clear"  — a lone "×" that unschedules; used on a calendar-cell chip.
 * All post to scheduleContentItem; the server revalidates /admin/calendar.
 *
 * "move" and "clear" render their form as `display: contents`, so the button
 * and any error message lay out as items of the chip's own flex row.
 */
export function ScheduleControl({
  itemId,
  scheduledFor,
  itemTitle,
  mode = "input",
}: {
  itemId: string;
  scheduledFor: string | null;
  /** The item's title, used to name the chip's buttons for screen readers. */
  itemTitle?: string;
  mode?: "input" | "move" | "clear";
}) {
  const [state, action, pending] = useActionState(scheduleContentItem, initialRoutineState);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // "move" only: set when the browser can't open the picker programmatically
  // (no HTMLInputElement.showPicker, e.g. Safari < 16), so the date input is
  // shown inline for the user to tap instead.
  const [inlinePicker, setInlinePicker] = useState(false);

  const chipError =
    state.status === "error" ? (
      <span role="alert" className="basis-full text-[10px] font-bold [overflow-wrap:anywhere]">
        {state.message}
      </span>
    ) : null;

  if (mode === "move") {
    const openPicker = () => {
      const input = inputRef.current;
      if (!input) return;
      try {
        if (typeof input.showPicker !== "function") throw new Error("unsupported");
        input.showPicker();
      } catch {
        setInlinePicker(true);
        // Focus after the re-render that makes the input visible.
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    };
    return (
      <form ref={formRef} action={action} className="contents">
        <input type="hidden" name="itemId" value={itemId} />
        <button
          type="button"
          onClick={openPicker}
          disabled={pending}
          aria-busy={pending || undefined}
          aria-label={itemTitle ? `Move “${itemTitle}” to another date` : "Move to another date"}
          title="Move to another date"
          className="inline-flex min-h-[28px] min-w-5 items-center justify-center gap-1 leading-none opacity-70 hover:opacity-100 disabled:opacity-50 pointer-coarse:min-h-10 pointer-coarse:min-w-0 pointer-coarse:flex-1 pointer-coarse:justify-start pointer-coarse:px-0.5 pointer-coarse:opacity-100"
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75">
            <rect x="2" y="3" width="12" height="11" />
            <path d="M2 6.5h12M5 1.5v3M11 1.5v3" />
          </svg>
          <span className="hidden min-w-0 truncate text-[10px] font-extrabold uppercase tracking-[0.08em] pointer-coarse:inline">
            {pending ? "Moving…" : "Move"}
          </span>
        </button>
        <label htmlFor={`move-${itemId}`} className="sr-only">
          New date
        </label>
        <input
          ref={inputRef}
          id={`move-${itemId}`}
          type="date"
          name="date"
          defaultValue={scheduledFor ?? ""}
          disabled={pending}
          // Hidden until the browser can't open it via showPicker(): it must
          // stay rendered (not display:none) for showPicker() to work.
          tabIndex={inlinePicker ? undefined : -1}
          aria-hidden={inlinePicker ? undefined : true}
          onChange={(e) => {
            const next = e.currentTarget.value;
            // Ignore a cleared picker (× unschedules) and a no-op pick.
            if (!next || next === scheduledFor) return;
            formRef.current?.requestSubmit();
          }}
          className={
            inlinePicker
              ? "w-full min-w-0 basis-full border border-current bg-transparent px-1 py-1 text-xs disabled:opacity-50 pointer-coarse:min-h-10"
              : "pointer-events-none absolute bottom-0 left-0 h-px w-px opacity-0"
          }
        />
        {chipError}
      </form>
    );
  }

  if (mode === "clear") {
    return (
      <form action={action} className="contents">
        <input type="hidden" name="itemId" value={itemId} />
        <input type="hidden" name="date" value="" />
        <button
          type="submit"
          disabled={pending}
          aria-label={itemTitle ? `Unschedule “${itemTitle}”` : "Unschedule"}
          title="Unschedule"
          className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center text-sm font-bold leading-none opacity-70 hover:opacity-100 disabled:opacity-50 pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:opacity-100"
        >
          ×
        </button>
        {chipError}
      </form>
    );
  }

  return (
    <form ref={formRef} action={action} className="flex items-center gap-1">
      <input type="hidden" name="itemId" value={itemId} />
      <label htmlFor={`sched-${itemId}`} className="sr-only">
        Schedule date
      </label>
      <input
        ref={inputRef}
        id={`sched-${itemId}`}
        type="date"
        name="date"
        defaultValue={scheduledFor ?? ""}
        disabled={pending}
        onChange={() => formRef.current?.requestSubmit()}
        className="border border-rule-border bg-transparent px-2 py-1.5 text-xs text-foreground disabled:opacity-50 pointer-coarse:min-h-10"
      />
      {scheduledFor && (
        <button
          type="button"
          onClick={() => {
            if (inputRef.current) inputRef.current.value = "";
            formRef.current?.requestSubmit();
          }}
          disabled={pending}
          className="text-[10px] font-extrabold uppercase tracking-[0.12em] text-muted hover:text-foreground disabled:opacity-50 pointer-coarse:min-h-10 pointer-coarse:px-2"
        >
          Clear
        </button>
      )}
      {state.status === "error" && <span className="text-[10px] text-brand-accent-deep">{state.message}</span>}
    </form>
  );
}
