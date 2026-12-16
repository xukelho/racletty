import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { version } from "../../package.json";
import LoginPage from "./LoginPage";

afterEach(cleanup);

describe("LoginPage", () => {
  it("displays the current alpha version", () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    expect(screen.getByText(`v${version} · Alpha`)).toBeInTheDocument();
  });
});
