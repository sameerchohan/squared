// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toast } from "./ui";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Toast", () => {
  it("says what happened and closes on its own", () => {
    const onClose = vi.fn();
    render(<Toast title="You've been added to Cabo" body="Say hi." onClose={onClose} duration={6000} />);
    expect(screen.getByRole("status")).toHaveTextContent("You've been added to Cabo");
    act(() => vi.advanceTimersByTime(5900));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(200));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("waits while it's hovered or focused, then starts over", () => {
    const onClose = vi.fn();
    render(<Toast title="Added" onClose={onClose} duration={6000} />);
    const toast = screen.getByRole("status");
    act(() => vi.advanceTimersByTime(4000));
    fireEvent.mouseEnter(toast);
    act(() => vi.advanceTimersByTime(20_000));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseLeave(toast);
    act(() => vi.advanceTimersByTime(5900));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(200));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.focus(screen.getByRole("button", { name: "Dismiss" }));
    act(() => vi.advanceTimersByTime(20_000));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("can be dismissed", () => {
    const onClose = vi.fn();
    render(<Toast title="Added" onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
