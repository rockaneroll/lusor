export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

export type ScrollRect = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>;

export type ScrollPlanInput = Readonly<{
  direction: ScrollDirection;
  referenceWidth: number;
  referenceHeight: number;
  amount?: number;
  pixels?: number;
  container?: ScrollRect;
}>;

export type ScrollSwipePlan = Readonly<{
  direction: ScrollDirection;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  referenceWidth: number;
  referenceHeight: number;
  pixels: number;
  amount?: number;
}>;

const DEFAULT_SCROLL_AMOUNT = 0.6;
const EDGE_PADDING_FRACTION = 0.1;
const START_BAND_FRACTION = 0.2;
const CONTAINER_INSET_PX = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function planScrollSwipe(input: ScrollPlanInput): ScrollSwipePlan {
  const vertical = input.direction === 'up' || input.direction === 'down';
  const axisLength = vertical ? input.referenceHeight : input.referenceWidth;
  const crossLength = vertical ? input.referenceWidth : input.referenceHeight;

  const amount =
    input.amount !== undefined && Number.isFinite(input.amount) && input.amount > 0
      ? Math.min(input.amount, 1)
      : DEFAULT_SCROLL_AMOUNT;

  const requestedPixels =
    input.pixels !== undefined && Number.isFinite(input.pixels) && input.pixels > 0
      ? Math.round(input.pixels)
      : Math.round(axisLength * amount);

  const edgePadding = Math.round(axisLength * EDGE_PADDING_FRACTION);
  const crossPadding = Math.round(crossLength * EDGE_PADDING_FRACTION);

  let minAxis = edgePadding;
  let maxAxis = Math.max(edgePadding + 1, axisLength - edgePadding);
  let cross = Math.round(crossLength / 2);

  if (input.container) {
    const cAxisMin = vertical ? input.container.y : input.container.x;
    const cAxisMax = vertical
      ? input.container.y + input.container.height
      : input.container.x + input.container.width;
    const cCrossMin = vertical ? input.container.x : input.container.y;
    const cCrossMax = vertical
      ? input.container.x + input.container.width
      : input.container.y + input.container.height;

    const clampedMin = Math.max(minAxis, Math.round(cAxisMin) + CONTAINER_INSET_PX);
    const clampedMax = Math.min(maxAxis, Math.round(cAxisMax) - CONTAINER_INSET_PX);
    if (clampedMax > clampedMin) {
      minAxis = clampedMin;
      maxAxis = clampedMax;
    }

    const clampedCrossMin = Math.max(crossPadding, Math.round(cCrossMin) + CONTAINER_INSET_PX);
    const clampedCrossMax = Math.min(
      crossLength - crossPadding,
      Math.round(cCrossMax) - CONTAINER_INSET_PX,
    );
    if (clampedCrossMax >= clampedCrossMin) {
      cross = Math.round((clampedCrossMin + clampedCrossMax) / 2);
    }
  }

  const maxSpan = Math.max(1, maxAxis - minAxis);
  const span = Math.max(1, Math.min(requestedPixels, maxSpan));
  const half = Math.round(span / 2);
  const center = Math.round((minAxis + maxAxis) / 2);

  let laneLow = clamp(center - half, minAxis, maxAxis - span);
  let laneHigh = laneLow + span;

  const startsLow = input.direction === 'up' || input.direction === 'left';
  const startBand = Math.round(axisLength * START_BAND_FRACTION);
  if (startsLow && laneLow < startBand) {
    const shift = Math.min(startBand - laneLow, maxAxis - laneHigh);
    laneLow += shift;
    laneHigh += shift;
  } else if (!startsLow && laneHigh > axisLength - startBand) {
    const shift = Math.min(laneHigh - (axisLength - startBand), laneLow - minAxis);
    laneLow -= shift;
    laneHigh -= shift;
  }

  const x1 = vertical ? cross : startsLow ? laneLow : laneHigh;
  const y1 = vertical ? (startsLow ? laneLow : laneHigh) : cross;
  const x2 = vertical ? cross : startsLow ? laneHigh : laneLow;
  const y2 = vertical ? (startsLow ? laneHigh : laneLow) : cross;

  return Object.freeze({
    direction: input.direction,
    x1,
    y1,
    x2,
    y2,
    referenceWidth: input.referenceWidth,
    referenceHeight: input.referenceHeight,
    pixels: Math.max(1, Math.round(Math.hypot(x2 - x1, y2 - y1))),
    ...(input.amount === undefined ? {} : { amount: input.amount }),
  });
}
