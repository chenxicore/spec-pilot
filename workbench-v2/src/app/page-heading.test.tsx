import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PageHeading } from "./page-heading";

it("shares the same heading structure with optional live counts and working actions", () => {
  const onClick = vi.fn();
  const view = render(<PageHeading title="项目库" meta="12 个项目" actions={<button onClick={onClick}>导入项目</button>} className="material-page-heading" />);
  const heading = screen.getByRole("heading", { level: 1, name: "项目库" });
  expect(heading.closest("header")).toHaveClass("page-heading", "material-page-heading");
  expect(screen.getByText("12 个项目")).toHaveAttribute("aria-live", "polite");
  fireEvent.click(screen.getByRole("button", { name: "导入项目" }));
  expect(onClick).toHaveBeenCalledOnce();

  view.rerender(<PageHeading title="素材库" meta="24 项" />);
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "素材库" }).closest("header")).toHaveClass("page-heading");
  expect(document.querySelector(".page-heading-actions")).not.toBeInTheDocument();
});

it("does not reserve empty metadata or actions when neither is needed", () => {
  render(<PageHeading title="评审" />);
  expect(screen.getByRole("heading", { name: "评审", level: 1 })).toBeInTheDocument();
  expect(document.querySelector(".page-heading-meta")).not.toBeInTheDocument();
  expect(document.querySelector(".page-heading-actions")).not.toBeInTheDocument();
});
