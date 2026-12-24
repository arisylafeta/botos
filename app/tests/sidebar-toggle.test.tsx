import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1280,
    height: 800,
  });
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

describe("SidebarToggle on desktop", () => {
  it("stays visible while the desktop sidebar is open and toggles between Hide and Show", () => {
    const view = render(
      <TooltipProvider>
        <SidebarProvider defaultOpen>
          <SidebarToggle />
        </SidebarProvider>
      </TooltipProvider>,
    );

    const hideButton = view.getByRole("button", { name: "Hide sidebar" });
    expect(hideButton).toBeTruthy();

    fireEvent.click(hideButton);

    const showButton = view.getByRole("button", { name: "Show sidebar" });
    expect(showButton).toBeTruthy();

    fireEvent.click(showButton);
    expect(view.getByRole("button", { name: "Hide sidebar" })).toBeTruthy();
  });
});
