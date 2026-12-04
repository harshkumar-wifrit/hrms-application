"use client";

import { useEffect, useRef } from "react";
import { normaliseEditorText, parseVisualTemplate, serializeVisualTemplate, type TemplatePart } from "./visual-template";
import { variableLabel } from "./notification-format";

function chip(name: string): HTMLSpanElement {
  const element = document.createElement("span");
  element.contentEditable = "false";
  element.dataset.field = name;
  element.className = "mx-0.5 inline-block rounded-md border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-primary align-baseline";
  element.textContent = variableLabel(name);
  return element;
}

function read(root: HTMLElement): TemplatePart[] {
  const result: TemplatePart[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      result.push({ kind: "text", value: normaliseEditorText(node.textContent ?? "") });
    } else if (node instanceof HTMLElement && node.dataset.field) {
      result.push({ kind: "field", name: node.dataset.field });
    } else if (node instanceof HTMLElement && node.tagName === "BR") {
      result.push({ kind: "text", value: "\n" });
    } else {
      node.childNodes.forEach(walk);
      if (node instanceof HTMLElement && node.tagName === "DIV" && node.nextSibling) result.push({ kind: "text", value: "\n" });
    }
  };
  root.childNodes.forEach(walk);
  return result;
}

function fill(root: HTMLElement, value: string, allowed: readonly string[]) {
  const parts = parseVisualTemplate(value, allowed);
  if (!parts) return;
  root.replaceChildren(...parts.map((part) => part.kind === "field" ? chip(part.name) : document.createTextNode(part.kind === "text" ? part.value : serializeVisualTemplate([part]))));
}

/**
 * A chip is not editable, so a caret that lands inside one drops whatever is typed next. Clicking the cut-off end of a
 * long line can do that; the caret moves to just after the chip instead.
 */
function leaveChip(root: HTMLElement) {
  const selection = window.getSelection();
  const node = selection?.anchorNode;
  const element = node instanceof HTMLElement ? node : node?.parentElement;
  const chip = element?.closest<HTMLElement>("[data-field]");
  if (!selection || !chip || !root.contains(chip)) return;
  const range = document.createRange();
  range.setStartAfter(chip);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

export function VisualTemplateEditor({ value, allowed, onChange, label, multiline = false, editorRef }: {
  value: string; allowed: readonly string[]; onChange: (value: string) => void; label: string; multiline?: boolean;
  editorRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ownRef.current;
    // Rebuild only when the text differs from what is shown, so an insert keeps the caret it has just placed.
    if (root && (root.childNodes.length === 0 || serializeVisualTemplate(read(root)) !== value)) fill(root, value, allowed);
  }, [value, allowed]);

  useEffect(() => {
    const track = () => { if (ownRef.current) rememberCaret(ownRef.current); };
    document.addEventListener("selectionchange", track);
    return () => document.removeEventListener("selectionchange", track);
  }, []);

  return <div
    ref={(node) => { ownRef.current = node; if (editorRef) editorRef.current = node; }}
    role="textbox" aria-label={label} aria-multiline={multiline} contentEditable suppressContentEditableWarning
    className={`min-h-10 rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-background ${multiline ? "min-h-44 whitespace-pre-wrap" : "whitespace-nowrap overflow-x-auto"}`}
    onInput={(event) => { onChange(serializeVisualTemplate(read(event.currentTarget))); }}
    onKeyDown={(event) => {
      if (!multiline && event.key === "Enter") event.preventDefault();
      if (event.key.length === 1) leaveChip(event.currentTarget);
    }}
    onMouseUp={(event) => leaveChip(event.currentTarget)}
    onPaste={(event) => {
      event.preventDefault();
      const plain = normaliseEditorText(event.clipboardData.getData("text/plain"));
      const selection = window.getSelection();
      if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const node = document.createTextNode(multiline ? plain : plain.replace(/[\r\n]+/g, " "));
      range.insertNode(node);
      range.setStartAfter(node); range.collapse(true);
      selection.removeAllRanges(); selection.addRange(range);
      event.currentTarget.dispatchEvent(new Event("input", { bubbles: true }));
    }}
  />;
}

/**
 * The caret last placed inside each editor. Choosing a detail moves focus to the "Add details" button or disclosure, which
 * takes the live selection with it; the remembered caret is what the chip is inserted at.
 */
const lastCaret = new WeakMap<HTMLElement, Range>();

function rememberCaret(root: HTMLElement) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !root.contains(selection.anchorNode)) return;
  lastCaret.set(root, selection.getRangeAt(0).cloneRange());
}

export function insertChipAtCursor(root: HTMLDivElement, name: string): string {
  const remembered = lastCaret.get(root);
  root.focus();
  const selection = window.getSelection();
  const range = document.createRange();
  if (remembered && root.contains(remembered.startContainer)) range.setStart(remembered.startContainer, remembered.startOffset);
  else { range.selectNodeContents(root); range.collapse(false); }
  range.deleteContents();
  const node = chip(name);
  range.insertNode(node);
  range.setStartAfter(node); range.collapse(true);
  selection?.removeAllRanges(); selection?.addRange(range);
  return serializeVisualTemplate(read(root));
}
