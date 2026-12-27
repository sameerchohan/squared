"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { CheckIcon, MoreIcon } from "./icons";
import { cx } from "./ui";

export type MenuEntry =
  | { kind?: "item"; label: string; onSelect: () => void; danger?: boolean }
  | { kind: "link"; label: string; href: string }
  | { kind: "radio"; label: string; checked: boolean; onSelect: () => void }
  | { kind: "heading"; label: string }
  | { kind: "separator" };

const ITEM =
  "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md px-3 text-left text-[14px] sm:min-h-9 sm:text-[13px] hover:bg-[var(--surface-subtle)] focus-visible:bg-[var(--surface-subtle)] focus-visible:outline-none";

/**
 * A button that opens a small menu: the "…" on a row, or the avatar in the
 * header. A real menu for a screen reader and the keyboard: Enter, Space or
 * ↓ opens it on the first item, arrows and Home/End move, Escape closes it
 * and returns focus to the button, Tab or a click elsewhere closes it.
 * Choosing a theme keeps it open, so the change can be seen and undone.
 */
export function ActionMenu({
  label,
  entries,
  trigger,
  triggerClassName,
  align = "right",
  header,
}: {
  /** The button's accessible name, and the menu's. */
  label: string;
  entries: MenuEntry[];
  /** What the button shows; "…" if not given. */
  trigger?: React.ReactNode;
  triggerClassName?: string;
  align?: "left" | "right";
  /** Shown at the top of the menu, not focusable (who's signed in). */
  header?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const outside = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function close(refocus: boolean) {
    setOpen(false);
    if (refocus) button.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      all[(at + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      all[e.key === "Home" ? 0 : all.length - 1]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      // Escape here closes the menu, not a dialog behind it.
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  }

  return (
    <div className="relative shrink-0">
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={trigger ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={
          triggerClassName ??
          "grid h-10 w-10 cursor-pointer place-items-center rounded-lg text-[var(--text-faint)] transition-colors duration-150 hover:bg-[var(--surface-subtle)] hover:text-[var(--text)] sm:h-8 sm:w-8"
        }
      >
        {trigger ?? <MoreIcon className="h-4 w-4" />}
      </button>
      {open && (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
          className={cx(
            "animate-in absolute top-full z-40 mt-1.5 w-max min-w-48 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--text)] shadow-[var(--shadow-lg)]",
            align === "right" ? "right-0" : "left-0"
          )}
        >
          {header && <div className="border-b border-[var(--border)] px-3 pb-2.5 pt-2 mb-1">{header}</div>}
          {entries.map((entry, i) => {
            if (entry.kind === "separator") return <div key={`sep-${i}`} role="separator" className="my-1 h-px bg-[var(--border)]" />;
            if (entry.kind === "heading")
              return (
                <p key={`h-${entry.label}`} className="eyebrow px-3 pb-1 pt-2 text-[var(--text-faint)]" aria-hidden="true">
                  {entry.label}
                </p>
              );
            if (entry.kind === "link")
              return (
                <Link key={entry.label} href={entry.href} role="menuitem" tabIndex={-1} className={ITEM} onClick={() => setOpen(false)}>
                  {entry.label}
                </Link>
              );
            if (entry.kind === "radio")
              return (
                <button
                  key={entry.label}
                  type="button"
                  role="menuitemradio"
                  aria-checked={entry.checked}
                  tabIndex={-1}
                  className={ITEM}
                  onClick={entry.onSelect}
                >
                  <span className="grid h-4 w-4 place-items-center">{entry.checked && <CheckIcon className="h-4 w-4 text-[var(--brand)]" />}</span>
                  {entry.label}
                </button>
              );
            return (
              <button
                key={entry.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={cx(ITEM, entry.danger ? "text-[var(--negative)]" : "text-[var(--text)]")}
                onClick={() => {
                  close(false);
                  entry.onSelect();
                }}
              >
                {entry.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
