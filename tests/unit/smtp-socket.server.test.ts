import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("node:net", async (original) => ({
  ...(await original<typeof import("node:net")>()),
  createConnection: h.connect,
}));
import { conectarSmtpSistema } from "@/lib/smtp-socket.server";

describe("conexión SMTP con DNS del sistema", () => {
  let socket: EventEmitter & { destroy: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    vi.useFakeTimers();
    socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
    h.connect.mockReset().mockReturnValue(socket);
  });
  afterEach(() => vi.useRealTimers());
  it("entrega el socket conectado sin fijar la IP ni marcarlo como cifrado", () => {
    const callback = vi.fn();
    conectarSmtpSistema({ host: "smtp-mail.outlook.com", port: 587 }, callback);
    expect(h.connect).toHaveBeenCalledWith({
      host: "smtp-mail.outlook.com",
      port: 587,
      family: 4,
    });
    expect(callback).not.toHaveBeenCalled();
    socket.emit("connect");
    expect(callback).toHaveBeenCalledExactlyOnceWith(null, { connection: socket });
    expect(callback.mock.calls[0]?.[1]).not.toHaveProperty("secured");
    expect(socket.destroy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("cierra una conexión detenida y no entrega un socket que conecte tarde", async () => {
    const callback = vi.fn();
    conectarSmtpSistema({ host: "smtp.example.test", connectionTimeout: 100 }, callback);
    await vi.advanceTimersByTimeAsync(101);
    expect(callback).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: "ETIMEDOUT" }),
    );
    expect(socket.destroy).toHaveBeenCalledOnce();
    socket.emit("connect");
    expect(callback).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("propaga un fallo DNS sin dejar una conexión o temporizador pendientes", () => {
    const callback = vi.fn();
    conectarSmtpSistema({ host: "smtp.example.test" }, callback);
    const error = Object.assign(new Error("DNS unavailable"), { code: "ENOTFOUND" });
    socket.emit("error", error);
    expect(callback).toHaveBeenCalledExactlyOnceWith(error);
    expect(socket.destroy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
