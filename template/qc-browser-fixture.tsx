import React, { useState } from "react";
import { AbsoluteFill, Composition, Img, registerRoot, staticFile, useDelayRender } from "remotion";

const Portrait: React.FC<{ requestHost?: string }> = ({ requestHost }) => {
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = useState(() => requestHost ? delayRender("QC network fixture") : null);
  React.useEffect(() => {
    if (handle === null) return;
    fetch(new URL("/onevideo-qc-fixture.png", `http://${requestHost}`))
      .then(() => cancelRender(new Error("non-local request unexpectedly succeeded")), () => continueRender(handle));
  }, [handle, requestHost, cancelRender, continueRender]);
  return (
    <AbsoluteFill style={{ backgroundColor: "#132437" }}>
      <Img src={staticFile("qc-panel.svg")} style={{ position: "absolute", inset: 0 }} />
      <div style={{ position: "absolute", left: 96, top: 480, width: 528, height: 180, background: "rgba(16,32,64,0.5)",
        color: "white", fontFamily: "Noto Sans CJK SC, sans-serif", fontSize: 56, textAlign: "center", lineHeight: "180px" }}>画面质检</div>
    </AbsoluteFill>
  );
};

registerRoot(() => <Composition id="QcPortrait" component={Portrait} defaultProps={{ requestHost: "" }}
  width={720} height={1280} fps={30} durationInFrames={30} />);
