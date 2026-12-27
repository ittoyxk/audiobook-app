import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * 当前激活的焦点陷阱栈：嵌套弹层（例如全屏播放页里的置顶设置浮层）同时激活时，
 * 只有最内层（最后激活）的陷阱响应 Tab / Esc，避免外层陷阱抢占焦点或把两层一起关掉。
 */
const activeTraps: symbol[] = [];

interface FocusTrapOptions {
  /** 按下 Esc 时触发（通常用于关闭弹层）。 */
  onEscape?: () => void;
  /** 打开后优先聚焦的元素选择器（相对容器）。 */
  initialFocus?: string;
  /** 额外依赖：弹层内容切换但 active 未变化时用来重新初始化焦点。 */
  triggerKey?: string;
}

/**
 * 弹层焦点管理：
 * - 打开时把焦点移入容器（优先 initialFocus，否则第一个可聚焦元素）；
 * - Tab / Shift+Tab 在容器内循环，避免焦点跑到被遮挡的背景层；
 * - 关闭后把焦点还给打开前的元素（延后一拍，等背景层的 inert 解除）。
 */
export function useFocusTrap(
  active: boolean,
  containerRef: RefObject<HTMLElement | null>,
  { onEscape, initialFocus, triggerKey }: FocusTrapOptions = {},
): void {
  const onEscapeRef = useRef(onEscape);
  const initialFocusRef = useRef(initialFocus);
  onEscapeRef.current = onEscape;
  initialFocusRef.current = initialFocus;

  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const trapId = Symbol("focus-trap");
    activeTraps.push(trapId);

    const focusInitial = () => {
      const current = containerRef.current ?? container;
      const selector = initialFocusRef.current;
      const preferred = selector ? current.querySelector<HTMLElement>(selector) : null;
      const target = preferred ?? current.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? current;
      if (target === current && !current.hasAttribute("tabindex")) current.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
    };
    const frame = window.requestAnimationFrame(focusInitial);

    const onKeyDown = (event: KeyboardEvent) => {
      // 只让最内层陷阱处理键盘事件；外层陷阱保持静默，焦点归还时才重新接管。
      if (activeTraps[activeTraps.length - 1] !== trapId) return;
      if (event.key === "Escape") {
        if (onEscapeRef.current) {
          event.preventDefault();
          event.stopPropagation();
          onEscapeRef.current();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const current = containerRef.current ?? container;
      const nodes = Array.from(current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (node) => node.offsetParent !== null || node === document.activeElement,
      );
      if (nodes.length === 0) {
        event.preventDefault();
        current.focus({ preventScroll: true });
        return;
      }
      const first = nodes[0]!;
      const last = nodes[nodes.length - 1]!;
      const focused = document.activeElement;
      if (event.shiftKey) {
        if (focused === first || !current.contains(focused)) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
      } else if (focused === last || !current.contains(focused)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKeyDown, true);
      const index = activeTraps.lastIndexOf(trapId);
      if (index >= 0) activeTraps.splice(index, 1);
      window.setTimeout(() => {
        if (previous && previous.isConnected) previous.focus({ preventScroll: true });
      }, 0);
    };
  }, [active, containerRef, triggerKey]);
}
