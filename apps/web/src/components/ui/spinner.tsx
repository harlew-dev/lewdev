// Source: ui.harlew.com
// Component: spinner
// Version: 0.12.0

/**
 * The blocks spinner is a port of loading.dev's "blocks" loader.
 *
 * Copyright (c) 2026 Jakub Krehel
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * Source: https://github.com/jakubkrehel/loading
 */
import type { CSSProperties } from "react";
import { cx } from "@/lib/lewui/cx";

export type SpinnerSweep = "diagonal" | "rows" | "columns";

export type SpinnerProps = {
  // Width and height of the 3x3 grid, in pixels.
  size?: number;
  // One full sweep, in milliseconds.
  duration?: number;
  // The order the cells animate in.
  sweep?: SpinnerSweep;
  // Pauses the animation in place.
  playing?: boolean;
  // What is loading, announced politely when given.
  label?: string;
  // Colour and placement; the cells paint with currentColor.
  className?: string;
};

const cells = Array.from({ length: 9 }, (_, index) => ({
  row: Math.floor(index / 3),
  column: index % 3,
}));

// An exact port of loading.dev's blocks spinner: nine cells on a 3x3 grid,
// each scaling from 1 to 0 and back, offset by a negative delay so the sweep
// travels diagonally (or by row/column) around the grid.
export function Spinner({
  size = 20,
  duration = 1300,
  sweep = "diagonal",
  playing = true,
  label,
  className,
}: SpinnerProps) {
  const count = sweep === "diagonal" ? 5 : 3;
  const style = {
    width: size,
    height: size,
    gap: size * 0.1,
    "--ui-spinner-duration": `${duration}ms`,
  } as CSSProperties;
  return (
    <>
      <div
        aria-hidden="true"
        data-slot="spinner"
        data-sweep={sweep}
        data-playing={playing ? undefined : "false"}
        className={cx("grid grid-cols-3 grid-rows-3", className)}
        style={style}
      >
        {cells.map(({ row, column }, index) => {
          const step =
            sweep === "rows" ? row : sweep === "columns" ? column : row + column;
          const delay = (duration * (step - count)) / count;
          return (
            <span
              key={index}
              data-slot="spinner-cell"
              className="animate-spinner-blocks bg-current motion-reduce:scale-80"
              style={{
                borderRadius: size * 0.0625,
                animationDelay: `${delay}ms`,
                animationPlayState: playing ? undefined : "paused",
              }}
            />
          );
        })}
      </div>
      {label && (
        <span role="status" className="sr-only">
          {label}
        </span>
      )}
    </>
  );
}
