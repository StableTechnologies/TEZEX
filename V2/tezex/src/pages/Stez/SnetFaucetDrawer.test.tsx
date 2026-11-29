import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import { SnetFaucetDrawer } from "./SnetFaucetDrawer";

const address = "tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb";
const operationHash =
  "oo111111111111111111111111111111111111111111111111111111111111111111111111111111111";

beforeEach(() => {
  jest.restoreAllMocks();
});

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return {
    promise,
    respond: (ok: boolean, payload: object) =>
      resolve({ ok, json: async () => payload } as Response),
  };
}

test("submits the selected Snet amount and displays the full operation hash", async () => {
  const request = jest.spyOn(global, "fetch").mockResolvedValue({
    ok: true,
    json: async () => ({ txHash: operationHash }),
  } as Response);

  render(
    <SnetFaucetDrawer
      open
      apiUrl="https://faucet-api.example"
      initialAddress={address}
      onClose={jest.fn()}
    />
  );

  fireEvent.change(screen.getByRole("slider", { name: "Faucet amount" }), {
    target: { value: "10000" },
  });
  fireEvent.click(screen.getByRole("button", { name: "SEND 10,000 XTZ" }));

  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  expect(request).toHaveBeenCalledWith(
    "https://faucet-api.example/api/claim",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        address,
        network: "snet",
        token: "xtz",
        amount: 10_000,
      }),
    })
  );
  expect(await screen.findByText(operationHash)).toBeInTheDocument();
});

test("rejects an invalid address before contacting the faucet", () => {
  const request = jest.spyOn(global, "fetch");

  render(
    <SnetFaucetDrawer
      open
      apiUrl="https://faucet-api.example"
      onClose={jest.fn()}
    />
  );

  fireEvent.change(screen.getByLabelText("DESTINATION ADDRESS"), {
    target: { value: "not-an-address" },
  });
  fireEvent.click(screen.getByRole("button", { name: "SEND 1,000 XTZ" }));

  expect(screen.getByRole("alert")).toHaveTextContent(
    "Enter a valid Tezos wallet address."
  );
  expect(request).not.toHaveBeenCalled();
});

test("confirms the submitted amount even if the slider moves before the response", async () => {
  const pending = deferredResponse();
  const request = jest.spyOn(global, "fetch").mockReturnValue(pending.promise);
  render(
    <SnetFaucetDrawer
      open
      apiUrl="https://faucet-api.example"
      initialAddress={address}
      onClose={jest.fn()}
    />
  );

  const slider = screen.getByRole("slider", { name: "Faucet amount" });
  fireEvent.change(slider, { target: { value: "100" } });
  fireEvent.click(screen.getByRole("button", { name: "SEND 100 XTZ" }));
  expect(JSON.parse(String(request.mock.calls[0][1]?.body)).amount).toBe(100);
  fireEvent.change(slider, { target: { value: "10000" } });
  expect(slider).toHaveValue("10000");
  await act(async () => pending.respond(true, { txHash: operationHash }));

  expect(
    screen.getByRole("heading", { name: "100 XTZ was sent on Snet." })
  ).toBeInTheDocument();
  expect(screen.getByText(operationHash)).toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);
});

test.each(["success", "error"])(
  "ignores a late %s after closing and reopening the drawer",
  async (outcome) => {
    const previous = deferredResponse();
    const current = deferredResponse();
    jest
      .spyOn(global, "fetch")
      .mockReturnValueOnce(previous.promise)
      .mockReturnValueOnce(current.promise);
    const props = {
      apiUrl: "https://faucet-api.example",
      initialAddress: address,
      onClose: jest.fn(),
    };
    const { rerender } = render(<SnetFaucetDrawer {...props} open />);
    fireEvent.click(screen.getByRole("button", { name: "SEND 1,000 XTZ" }));
    rerender(<SnetFaucetDrawer {...props} open={false} />);
    rerender(<SnetFaucetDrawer {...props} open />);

    fireEvent.change(screen.getByRole("slider"), { target: { value: "200" } });
    await act(async () =>
      previous.respond(outcome === "success", {
        txHash: "old-operation",
        error: "old error",
      })
    );
    expect(screen.queryByText("TEST XTZ SENT")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("slider")).toHaveValue("200");

    fireEvent.click(screen.getByRole("button", { name: "SEND 200 XTZ" }));
    expect(screen.getByRole("button", { name: "SENDING…" })).toBeDisabled();
    await act(async () => current.respond(true, { txHash: operationHash }));
    expect(
      screen.getByRole("heading", { name: "200 XTZ was sent on Snet." })
    ).toBeInTheDocument();
    expect(screen.getByText(operationHash)).toBeInTheDocument();
  }
);
