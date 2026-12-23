import React from "react";

import {
  Composition,
  type CalculateMetadataFunction
} from "remotion";

import {
  VideoComposition
} from "./VideoComposition";

import {
  CardShowcaseComposition,
  defaultCardShowcaseProps
} from "./CardShowcaseComposition";

import {
  StockBackgroundComposition,
  StockCommercialComposition,
  defaultStockBackgroundProps,
  defaultStockCommercialProps,
  type StockCommercialProps
} from "./StockCommercialComposition";

import {
  CARD_SHOWCASE_FORMAT
} from "../lib/video-studio/cardShowcase";

import {
  PLATFORM_PRESETS
} from "../lib/video-studio/presets";

import type {
  VideoProject
} from "../lib/video-studio/types";

const defaultProject: VideoProject =
  {
    id:
      "preview",

    title:
      "Preview",

    projectType:
      "PRODUCT_COMMERCIAL",

    aspectRatio:
      "9:16",

    fps:
      30,

    scenes: [
      {
        id:
          "scene-1",

        assetUrl:
          "https://dummyimage.com/1080x1920/18181b/ffffff.png&text=BossLister+Video+Studio",

        assetType:
          "image",

        durationSeconds:
          3,

        headline:
          "Preview",

        supportingText:
          "BossLister Video Studio",

        textPosition:
          "bottom",

        transition:
          "fade",

        motion:
          "zoom-in",

        cropMode:
          "cover"
      }
    ],

    audio: {
      musicVolume:
        0.35,

      narrationVolume:
        1,

      fadeInSeconds:
        0.5,

      fadeOutSeconds:
        1
    },

    cta: {
      text:
        "Shop now",

      destinationUrl:
        "",

      showQrCode:
        false
    },

    renderStatus:
      "DRAFT",

    renderProgress:
      0,

    createdAt:
      new Date(0)
        .toISOString(),

    updatedAt:
      new Date(0)
        .toISOString()
  };

const calculateMetadata:
  CalculateMetadataFunction<{
    project:
      VideoProject;
  }> =
  ({
    props
  }) => {
    const project =
      props.project ||
      defaultProject;

    const canvas =
      PLATFORM_PRESETS[
        project.aspectRatio
      ] ||
      PLATFORM_PRESETS[
        "9:16"
      ];

    const fps =
      project.fps ||
      30;

    const durationInFrames =
      Math.max(
        1,

        project.scenes.reduce(
          (
            sum,
            scene
          ) =>
            sum +
            Math.max(
              1,
              Math.round(
                scene.durationSeconds *
                  fps
              )
            ),
          0
        )
      );

    return {
      width:
        canvas.width,

      height:
        canvas.height,

      fps,

      durationInFrames
    };
  };

export const RemotionRoot:
  React.FC =
  () => {
    return (
      <>
        <Composition
          id="BossListerVideo"

          component={
            VideoComposition
          }

          durationInFrames={
            90
          }

          fps={
            30
          }

          width={
            1080
          }

          height={
            1920
          }

          defaultProps={{
            project:
              defaultProject
          }}

          calculateMetadata={
            calculateMetadata
          }
        />

        <Composition
          id="CardShowcase"

          component={
            CardShowcaseComposition
          }

          durationInFrames={
            CARD_SHOWCASE_FORMAT.durationInFrames
          }

          fps={
            CARD_SHOWCASE_FORMAT.fps
          }

          width={
            CARD_SHOWCASE_FORMAT.width
          }

          height={
            CARD_SHOWCASE_FORMAT.height
          }

          defaultProps={{
            card:
              defaultCardShowcaseProps
          }}
        />

        <Composition
          id="StockBackground"

          component={
            StockBackgroundComposition
          }

          durationInFrames={
            300
          }

          fps={
            30
          }

          width={
            1080
          }

          height={
            1920
          }

          defaultProps={{
            background:
              defaultStockBackgroundProps
          }}

          calculateMetadata={({
            props
          }: {
            props: {
              background?: {
                seconds?: number;
              };
            };
          }) => {
            const fps = 30;
            const seconds =
              props.background?.seconds;

            return {
              durationInFrames:
                typeof seconds === "number" &&
                seconds > 0
                  ? Math.round(seconds * fps)
                  : 300,
              fps,
              width: 1080,
              height: 1920
            };
          }}
        />

        <Composition
          id="StockCommercial"

          component={
            StockCommercialComposition
          }

          durationInFrames={
            270
          }

          fps={
            30
          }

          width={
            1080
          }

          height={
            1920
          }

          defaultProps={{
            commercial:
              defaultStockCommercialProps
          }}

          calculateMetadata={({
            props
          }: {
            props: {
              commercial?: Partial<StockCommercialProps>;
            };
          }) => {
            const fps = 30;
            const commercial =
              props.commercial ||
              defaultStockCommercialProps;
            const totalSeconds =
              commercial.totalSeconds;

            return {
              durationInFrames:
                typeof totalSeconds === "number" &&
                totalSeconds > 0
                  ? Math.round(totalSeconds * fps)
                  : 270,
              fps,
              width: 1080,
              height: 1920
            };
          }}
        />
      </>
    );
  };
