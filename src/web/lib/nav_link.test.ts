import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { takeNavLink } from "./nav_link.ts";

describe("nav_link", () => {
  it("lit inbox et new, et rend l'adresse sans le paramètre (les autres restent)", () => {
    assert.deepEqual(takeNavLink("https://myboby.org/?nav=inbox"), { link: "inbox", rest: "/" });
    assert.deepEqual(takeNavLink("http://127.0.0.1:8787/?ui=legacy&nav=new#x"), { link: "new", rest: "/?ui=legacy#x" });
  });
  it("ignore une adresse sans lien ou avec un espace inconnu", () => {
    assert.equal(takeNavLink("https://myboby.org/"), null);
    assert.equal(takeNavLink("https://myboby.org/?nav=settings"), null);
    assert.equal(takeNavLink("https://myboby.org/?nav="), null);
  });
});
