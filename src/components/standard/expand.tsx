"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import { IconGeometry } from "@/components/icons";

// The standard's Expand (.ai/design/standard/project/components/Expand/README.md): an inline
// expansion that opens directly under the line that owns it, inside the same container, and pushes
// the lines below it down. Its motion lives in `expand.css` (height through `grid-template-rows`,
// the content fading and dropping 4 px 80 ms later; closing is faster and takes `ease-exit`), driven
// by `data-open` alone: nothing here waits for `transitionend`.
//
//   <ExpandGroup>                      one open at a time; a pointer-down outside closes it (`closeOnOutside`)
//     <ExpandItem head={({ triggerProps }) => (… <ExpandMoreButton triggerProps={triggerProps} /> …)}>
//       <ExpandAction icon={…}>Przypnij do pozycji…</ExpandAction>   a finished action closes it
//     </ExpandItem>
//   </ExpandGroup>
//
// An item is its group's by default. Given `open` and `onOpenChange` it is controlled by its owner instead (a
// state the screen also reads): the group's one-at-a-time rule and its pointer-down outside do not reach it, and
// a tap on its trigger or a finished action asks `onOpenChange`. `keepMounted={false}` takes its content out of
// the document once it is closed and its exit has run (a timer reading `--duration-fast`, 0 under reduced
// motion, never an animation event).

/** What a trigger must carry: the state the standard asks it to report, and the tap that toggles. */
export interface ExpandTriggerProps {
  type: "button";
  "aria-expanded": boolean;
  "aria-controls": string;
  onClick: () => void;
}

interface GroupState {
  openId: string | null;
  toggle: (id: string) => void;
  close: (id: string) => void;
}

interface ItemState {
  open: boolean;
  close: () => void;
}

const GroupContext = createContext<GroupState | null>(null);
const ItemContext = createContext<ItemState | null>(null);

/**
 * A group allows one open expansion at a time: opening another closes the first. A pointer-down
 * outside the group closes the open one. A single expansion is a group of one.
 * `defaultOpenId` is the `id` of an item that starts open.
 */
export function ExpandGroup({
  children,
  className,
  defaultOpenId = null,
  closeOnOutside = true,
}: {
  children: ReactNode;
  className?: string;
  defaultOpenId?: string | null;
  /** A pointer-down outside the group closes its open item. `false` for an expansion that stays open until its own trigger. */
  closeOnOutside?: boolean;
}) {
  const [openId, setOpenId] = useState<string | null>(defaultOpenId);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openId === null || !closeOnOutside) return;
    const outside = (event: PointerEvent) => {
      if (root.current !== null && event.target instanceof Node && !root.current.contains(event.target)) {
        setOpenId(null);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [openId, closeOnOutside]);

  const toggle = useCallback((id: string) => setOpenId((held) => (held === id ? null : id)), []);
  const close = useCallback((id: string) => setOpenId((held) => (held === id ? null : held)), []);
  const state = useMemo<GroupState>(() => ({ openId, toggle, close }), [openId, toggle, close]);

  return (
    <GroupContext.Provider value={state}>
      <div ref={root} className={className}>
        {children}
      </div>
    </GroupContext.Provider>
  );
}

/** How long a closing expansion takes: `--duration-fast`, and nothing under reduced motion. */
function exitMs(element: Element): number {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  const raw = getComputedStyle(element).getPropertyValue("--duration-fast").trim();
  const value = parseFloat(raw);
  if (!Number.isFinite(value)) return 0;
  if (raw.endsWith("ms")) return value;
  return raw.endsWith("s") ? value * 1000 : 0;
}

/**
 * One expansion: `head` draws the line that owns it, with its trigger; `children` is what opens
 * under that line. `id` is stable across renders and names the item inside its group.
 */
export function ExpandItem({
  id,
  head,
  children,
  className,
  indent = true,
  open: controlledOpen,
  onOpenChange,
  keepMounted = true,
  ...rest
}: {
  id?: string;
  head: (state: { open: boolean; triggerProps: ExpandTriggerProps; close: () => void }) => ReactNode;
  children: ReactNode;
  className?: string;
  /** The 18 px left indent and 6 px bottom padding of action lines (AC29). `false` for content that is a block of its own. */
  indent?: boolean;
  /** Controlled: the owner holds the state. Needs `onOpenChange`; the group's rules do not reach this item. */
  open?: boolean;
  /** Controlled: asked for the next state by a tap on the trigger (`!open`) and by a finished action (`false`). */
  onOpenChange?: (open: boolean) => void;
  /** `false`: the content is absent from the document while closed, once the exit has run. */
  keepMounted?: boolean;
} & Omit<HTMLAttributes<HTMLDivElement>, "id" | "children" | "className">) {
  const group = useContext(GroupContext);
  if (group === null) throw new Error("ExpandItem must sit inside an ExpandGroup");
  const generated = useId();
  const itemId = id ?? generated;
  const panelId = `${generated}-panel`;
  const controlled = controlledOpen !== undefined;
  const open = controlled ? controlledOpen : group.openId === itemId;

  const { toggle, close: closeInGroup } = group;
  const close = useCallback(
    () => (controlled ? onOpenChange?.(false) : closeInGroup(itemId)),
    [controlled, onOpenChange, closeInGroup, itemId],
  );
  const item = useMemo<ItemState>(() => ({ open, close }), [open, close]);
  const triggerProps: ExpandTriggerProps = {
    type: "button",
    "aria-expanded": open,
    "aria-controls": panelId,
    onClick: () => (controlled ? onOpenChange?.(!open) : toggle(itemId)),
  };

  // `keepMounted={false}`: opening mounts the content at once (before the first paint of the open state);
  // closing keeps it until the exit has run.
  const panel = useRef<HTMLDivElement>(null);
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  useEffect(() => {
    if (open || keepMounted) return;
    const timer = window.setTimeout(() => setPresent(false), panel.current ? exitMs(panel.current) : 0);
    return () => window.clearTimeout(timer);
  }, [open, keepMounted]);

  return (
    <ItemContext.Provider value={item}>
      <div {...rest} data-expand-item data-open={open ? "" : undefined} className={`expand-item${className ? ` ${className}` : ""}`}>
        {head({ open, triggerProps, close })}
        <div ref={panel} id={panelId} className="expand-panel">
          <div className="expand-clip">
            {/* `inert`: a closed expansion's lines are neither tabbable nor read out. */}
            <div className={`expand-content${indent ? "" : " expand-content--flush"}`} inert={!open}>
              {keepMounted || present ? children : null}
            </div>
          </div>
        </div>
      </div>
    </ItemContext.Provider>
  );
}

/** For an action that decides itself when it is finished (a write that may fail leaves it open). */
export function useExpandItem(): ItemState {
  const item = useContext(ItemContext);
  if (item === null) throw new Error("useExpandItem must be used inside an ExpandItem");
  return item;
}

/** The ⋯ trigger: lucide `ellipsis` at 20 px, stroke 2.5, in a 44 px round button; while open it keeps a `fill-muted` ground. */
export function ExpandMoreButton({
  triggerProps,
  label,
  className,
}: {
  triggerProps: ExpandTriggerProps;
  label: string;
  className?: string;
}) {
  return (
    <button {...triggerProps} aria-label={label} className={`expand-more focus-ring${className ? ` ${className}` : ""}`}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <IconGeometry name="ellipsis" />
      </svg>
    </button>
  );
}

/** A chevron that turns over the same duration and easing as the height; put it inside the trigger. */
export function ExpandChevron({ className }: { className?: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={`expand-chevron shrink-0${className ? ` ${className}` : ""}`} aria-hidden="true">
      <IconGeometry name="chevron-down" />
    </svg>
  );
}

/**
 * An action line's look: full width, `t-body` at 600, a `line` hairline above it. For an action
 * that is a link; a button uses `ExpandAction`. The icon (16 px) goes first.
 */
export const EXPAND_ACTION_CLASS =
  "press focus-ring flex w-full items-center gap-2.5 border-0 border-t border-line bg-transparent py-2.75 text-left t-body font-semibold text-ink disabled:opacity-(--opacity-disabled)";

/**
 * An action inside an expansion. A finished action closes the expansion (`closes`, on by default);
 * an action that may fail passes `closes={false}` and calls `useExpandItem().close()` itself.
 * `note` is a 12 px line under the label (the no-plan note of a disabled action).
 */
export function ExpandAction({
  icon,
  note,
  closes = true,
  onClick,
  className,
  children,
  ...rest
}: {
  icon: ReactNode;
  note?: ReactNode;
  closes?: boolean;
  children: ReactNode;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  const item = useExpandItem();
  return (
    <button
      type="button"
      {...rest}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        onClick?.(event);
        if (closes && !event.defaultPrevented) item.close();
      }}
      className={`${EXPAND_ACTION_CLASS}${className ? ` ${className}` : ""}`}
    >
      {icon}
      <span className="flex min-w-0 flex-col">
        {children}
        {note !== undefined && <span className="t-caption font-normal text-ink-muted">{note}</span>}
      </span>
    </button>
  );
}
