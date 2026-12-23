import type { ComponentType } from "react";

export interface StockCommercialChoiceItem {
  id?: string;
  title?: string;
  category?: string | null;
  lane?: string | null;
  imageUrl?: string;
  photoUrl?: string;
  [key: string]: unknown;
}

export interface StockCommercialChoiceProps {
  items?: StockCommercialChoiceItem[];
  onJustItems: (items: StockCommercialChoiceItem[]) => Promise<void> | void;
  onStockCommercial: (args: {
    items: StockCommercialChoiceItem[];
    backgroundId: string;
    category: string;
    mode: "single" | "roundup";
    bannerMode: "off" | "start-end" | "whole";
    bannerText: string;
    introText: string;
    outroText: string;
    fontSize: "small" | "medium" | "big";
    speed: "calm" | "normal" | "fast";
  }) => Promise<void> | void;
  onClose: () => void;
}

declare const StockCommercialChoice: ComponentType<StockCommercialChoiceProps>;
export default StockCommercialChoice;
