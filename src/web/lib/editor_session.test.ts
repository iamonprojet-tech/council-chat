import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { clearEditorSessions, hasUnsavedEditorSessions, useEditorSession } from "./editor_session.ts";

type Session = ReturnType<typeof useEditorSession>;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

function renderSession(key: string): Session {
  let captured: Session | undefined;
  function Probe() {
    captured = useEditorSession(key);
    return createElement("span", null, captured.value.code);
  }
  const markup = renderToStaticMarkup(createElement(Probe));
  assert.match(markup, /^<span>/);
  assert.ok(captured);
  return captured;
}

function browserBoundary() {
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
}

afterEach(() => {
  clearEditorSessions();
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

test("server renders never retain another request's editor session", () => {
  Reflect.deleteProperty(globalThis, "window");
  const first = renderSession("same-project");
  first.update("code", "private request content");
  first.update("dirty", true);
  assert.notEqual(renderSession("same-project").value.code, "private request content");
  assert.equal(renderSession("same-project").value.dirty, false);
  assert.equal(hasUnsavedEditorSessions(), false);
});

test("browser sessions persist by project and keep other projects independent", () => {
  browserBoundary();
  const first = renderSession("project-a");
  first.update("code", "pending edit A");
  first.update("dirty", true);
  const remounted = renderSession("project-a");
  assert.equal(remounted.value.code, "pending edit A");
  assert.equal(remounted.value.dirty, true);
  const other = renderSession("project-b");
  assert.notEqual(other.value.code, "pending edit A");
  assert.equal(other.value.dirty, false);
  other.update("code", "pending edit B");
  assert.equal(renderSession("project-a").value.code, "pending edit A");
  assert.equal(renderSession("project-b").value.code, "pending edit B");
});

test("pending changes and saves independently prevent silent navigation", () => {
  browserBoundary();
  const session = renderSession("project-a");
  assert.equal(hasUnsavedEditorSessions(), false);
  session.update("dirty", true);
  assert.equal(hasUnsavedEditorSessions(), true);
  session.update("saving", true);
  session.update("dirty", false);
  assert.equal(hasUnsavedEditorSessions(), true);
  session.update("saving", false);
  assert.equal(hasUnsavedEditorSessions(), false);
});

test("logout invalidates old updates even after the same project is reopened", () => {
  browserBoundary();
  const beforeLogout = renderSession("project-a");
  beforeLogout.update("code", "old account content");
  beforeLogout.update("saving", true);
  clearEditorSessions();
  assert.equal(hasUnsavedEditorSessions(), false);
  const afterLogout = renderSession("project-a");
  afterLogout.update("code", "new account content");
  beforeLogout.update("code", "late old response");
  beforeLogout.update("dirty", true);
  beforeLogout.update("revision", () => ({ draft_version: 999 }));
  const current = renderSession("project-a");
  assert.equal(current.value.code, "new account content");
  assert.equal(current.value.dirty, false);
  assert.deepEqual(current.value.revision, {});
  assert.equal(hasUnsavedEditorSessions(), false);
});
