import { launchLoopbackBrowserQa } from "../context/language-model/loopback-browser-qa-launch";

const good = "http://127.0.0.1:23456/qa-start/" + "a".repeat(32);
const make = (url = good) => ({
  start: jest.fn(async () => url), finish: jest.fn(async () => false),
});

test("launches one local URL and leaves the fixture available for explicit finish", async () => {
  const bridge = make();
  const open = jest.fn(async (_url: string) => {});
  await launchLoopbackBrowserQa(bridge, open, () => true);
  expect(open).toHaveBeenCalledWith(good);
  expect(bridge.finish).not.toHaveBeenCalled();
});

test.each([good + "?x=1", good + "\n", good.replace("127.0.0.1", "localhost"), good.replace("23456", "99999")])(
  "does not open a URL outside the exact fixture format", async url => {
    const bridge = make(url), open = jest.fn();
    await expect(launchLoopbackBrowserQa(bridge, open, () => true)).rejects.toThrow("Invalid local QA URL");
    expect(open).not.toHaveBeenCalled();
    expect(bridge.finish).toHaveBeenCalledTimes(1);
  },
);

test("opening failure stops the fixture without masking the original failure", async () => {
  const bridge = make();
  bridge.finish.mockRejectedValue(new Error("cleanup"));
  const open = jest.fn(async () => { throw new Error("browser unavailable"); });
  await expect(launchLoopbackBrowserQa(bridge, open, () => true)).rejects.toThrow("browser unavailable");
  expect(bridge.finish).toHaveBeenCalledTimes(1);
});

test("leaving the screen while the browser opens stops the fixture", async () => {
  const bridge = make();
  let active = true;
  const open = jest.fn(async () => { active = false; });
  await expect(launchLoopbackBrowserQa(bridge, open, () => active)).rejects.toThrow("QA screen closed");
  expect(bridge.finish).toHaveBeenCalledTimes(1);
});
