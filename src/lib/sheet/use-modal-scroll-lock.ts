"use client";

import { useEffect } from "react";

// One scroll lock for every bottom sheet. Called by a sheet while it is mounted (each is mounted
// only while open). `overflow: hidden` on `body` does not stop iOS Safari scrolling the page behind
// a modal, so the page is pinned instead: `body` becomes `position: fixed` at the scroll offset it
// had, which leaves nothing to scroll for a touch to chain into, and on release the offset is put
// back. Counted, because a sheet can open another (the cash sheet's picker): the page is released
// when the last one closes.
let holders = 0;
let savedY = 0;

function lock() {
  if (holders++ > 0) return;
  savedY = window.scrollY;
  const style = document.body.style;
  style.position = "fixed";
  style.top = `${-savedY}px`;
  style.left = "0";
  style.right = "0";
  style.width = "100%";
}

function unlock() {
  if (--holders > 0) return;
  holders = 0;
  const style = document.body.style;
  style.position = "";
  style.top = "";
  style.left = "";
  style.right = "";
  style.width = "";
  window.scrollTo(0, savedY);
}

export function useModalScrollLock() {
  useEffect(() => {
    lock();
    return unlock;
  }, []);
}
