/** 通用输入校验错误：HTTP 层映射为 400。 */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}
