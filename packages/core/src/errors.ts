import type { ErrorCode } from "./types.ts";

export class SwarmBoardError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "SwarmBoardError";
    this.code = code;
  }
}

export const fail = (code: ErrorCode, message: string): never => {
  throw new SwarmBoardError(code, message);
};
