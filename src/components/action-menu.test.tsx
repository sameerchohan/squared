// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionMenu } from "./action-menu";

afterEach(cleanup);

function setup() {
  const remove = vi.fn();
  const dark = vi.fn();
  render(
    <>
      <ActionMenu
        label="Options for Priya"
        entries={[
          { label: "Make owner", onSelect: vi.fn() },
          { kind: "separator" },
          { kind: "heading", label: "Theme" },
          { kind: "radio", label: "Dark", checked: false, onSelect: dark },
          { label: "Remove", danger: true, onSelect: remove },
        ]}
      />
      <button type="button">elsewhere</button>
    </>
  );
  return { remove, dark, button: screen.getByRole("button", { name: "Options for Priya" }) };
}

describe("ActionMenu", () => {
  it("opens on the first item, moves with arrows and Home/End, wrapping", () => {
    const { button } = setup();
    button.focus();
    fireEvent.keyDown(button, { key: "ArrowDown" });
    const menu = screen.getByRole("menu", { name: "Options for Priya" });
    expect(screen.getByRole("menuitem", { name: "Make owner" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(screen.getByRole("menuitemradio", { name: "Dark" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "End" });
    expect(screen.getByRole("menuitem", { name: "Remove" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "Make owner" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(screen.getByRole("menuitem", { name: "Remove" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "Home" });
    expect(screen.getByRole("menuitem", { name: "Make owner" })).toHaveFocus();
  });

  it("Escape closes it, puts focus back, and goes no further", () => {
    const { button } = setup();
    const outer = vi.fn();
    document.addEventListener("keydown", outer);
    fireEvent.click(button);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(outer).not.toHaveBeenCalled();
    document.removeEventListener("keydown", outer);
  });

  it("an item closes it and acts; a radio acts and stays open", () => {
    const { button, remove, dark } = setup();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Dark" }));
    expect(dark).toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(remove).toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("a click elsewhere closes it; a click inside doesn't", () => {
    const { button } = setup();
    fireEvent.click(button);
    fireEvent.pointerDown(screen.getByRole("menu"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByRole("button", { name: "elsewhere" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
