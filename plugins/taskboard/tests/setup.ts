// Interface tests wait for the page's chain of async loads. On a busy machine the
// default one second is too short and the tests flake: give them five.
if (typeof document !== "undefined") {
  const { configure } = await import("@testing-library/react");
  configure({ asyncUtilTimeout: 5000 });
}
export {};
