import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { ModelPreview } from "./ModelPreview";
import { openModel, type ModelView } from "./modelView";

vi.mock("./modelView", () => ({ openModel: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

function createView(): ModelView {
  return {
    height: 6, base: -3, layers: [{ name: "floor", example: "Quarto" }, { name: "stairs", example: "Escada" }],
    cut: vi.fn(), hideLayers: vi.fn(), fit: vi.fn(), zoom: vi.fn(), setZUp: vi.fn(() => 4), dispose: vi.fn(),
  };
}

it("cuts at the model elevation even with a basement and restores hidden layers on reset", async () => {
  const user = userEvent.setup();
  const view = createView();
  vi.mocked(openModel).mockResolvedValue({ view, warning: "" });
  const { unmount } = render(<ModelPreview fileName="piso.glb" format="glb" content={new Blob()} />);
  await user.click(await screen.findByRole("button", { name: "Corte" }));
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "1,65 m");
  expect(view.cut).toHaveBeenCalledWith((1.65 + 3) / 6);
  await user.click(screen.getByRole("button", { name: "Camadas" }));
  await user.click(screen.getByRole("checkbox", { name: "stairs" }));
  expect(view.hideLayers).toHaveBeenCalledWith(new Set(["stairs"]));
  await user.click(screen.getByRole("button", { name: "Repor vista 3D" }));
  expect(view.hideLayers).toHaveBeenLastCalledWith(new Set());
  expect(view.cut).toHaveBeenLastCalledWith(null);
  expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  unmount();
  expect(vi.mocked(openModel).mock.calls[0][3].aborted).toBe(true);
  expect(view.dispose).toHaveBeenCalledOnce();
});

it("retries a failed preview and permits axis changes without assuming a metric unit for STL", async () => {
  const user = userEvent.setup();
  const view = createView();
  vi.mocked(openModel).mockRejectedValueOnce(new Error("WebGL 2")).mockResolvedValue({ view, warning: "" });
  render(<ModelPreview fileName="casa.stl" format="stl" content={new Blob()} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("WebGL 2");
  await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
  await user.click(await screen.findByRole("button", { name: "Corte" }));
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "65%");
  await user.click(screen.getByRole("button", { name: "Mudar o eixo vertical" }));
  expect(view.setZUp).toHaveBeenCalledWith(true);
  expect(view.cut).toHaveBeenLastCalledWith(null);
});
