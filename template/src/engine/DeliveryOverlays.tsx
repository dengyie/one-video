import React from "react";
import { Watermark } from "../components/Watermark";
import { Captions } from "./Captions";
import { useTimeline } from "./context";

export const DeliveryOverlays: React.FC = () => {
  const { watermark } = useTimeline();
  return (
    <>
      <Captions />
      <div data-probe="skip" style={{ display: "contents" }}>
        {watermark && <Watermark mark={watermark} />}
      </div>
    </>
  );
};
