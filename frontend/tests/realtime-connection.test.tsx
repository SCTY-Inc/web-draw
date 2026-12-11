import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RealtimeCopilot } from "../src/copilot/realtime";

const csrf = () => Response.json({ token: "token", header: "x-csrf-token" });
const session = () => Response.json({ client_secret: "secret", model: "test" });

function microphone() {
  const track = { enabled: true, stop: vi.fn() };
  return {
    track,
    stream: { getAudioTracks: () => [track], getTracks: () => [track] },
  };
}

const fetchMock = vi.fn<typeof fetch>();
const getUserMedia = vi.fn();
const peerOpened = vi.fn();
const peerClosed = vi.fn();
const setRemoteDescription = vi.fn();
let client: RealtimeCopilot;

beforeEach(() => {
  vi.resetAllMocks();
  getUserMedia.mockResolvedValue(microphone().stream);
  fetchMock.mockImplementation(async (url) => {
    if (url === "/api/csrf-token") return csrf();
    if (url === "/api/realtime/session") return session();
    return new Response("answer");
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("document", { createElement: () => ({}) });
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      addTrack = vi.fn();
      createOffer = async () => ({ sdp: "offer" });
      setLocalDescription = vi.fn();
      setRemoteDescription = setRemoteDescription;
      createDataChannel = () => ({ close: vi.fn() });
      close = peerClosed;
      constructor() {
        peerOpened();
      }
    },
  );
  client = new RealtimeCopilot({ toolSchemas: [], runTool: async () => "" });
});

afterEach(() => {
  client.disconnect();
  vi.unstubAllGlobals();
});

it("keeps Stop in effect while the first request is pending", async () => {
  const request = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(request.promise);
  const pending = client.connect();

  client.disconnect();
  request.resolve(csrf());
  await pending;

  expect(client.state).toBe("idle");
  expect(peerOpened).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("releases a microphone granted after Stop", async () => {
  const { track, stream } = microphone();
  const permission = Promise.withResolvers<typeof stream>();
  getUserMedia.mockReturnValueOnce(permission.promise);
  const pending = client.connect();
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());

  client.disconnect();
  permission.resolve(stream);
  await pending;

  expect(track.stop).toHaveBeenCalledOnce();
  expect(peerClosed).toHaveBeenCalledOnce();
  expect(client.state).toBe("idle");
});

it("ignores a late WebRTC answer after Stop and reconnect", async () => {
  const exchange = Promise.withResolvers<Response>();
  fetchMock.mockResolvedValueOnce(csrf());
  fetchMock.mockResolvedValueOnce(session());
  fetchMock.mockReturnValueOnce(exchange.promise);
  const pending = client.connect();
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

  client.disconnect();
  await client.connect();
  exchange.resolve(new Response("old answer"));
  await pending;

  expect(client.state).toBe("live");
  expect(setRemoteDescription).toHaveBeenCalledExactlyOnceWith({
    type: "answer",
    sdp: "answer",
  });
});
