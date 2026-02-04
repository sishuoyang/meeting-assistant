const now = () => new Date().toISOString();

const format = (level: string, message: string) =>
  `[${now()}] [${level}] ${message}`;

export const logger = {
  info(message: string) {
    console.log(format("INFO", message));
  },
  warn(message: string) {
    console.warn(format("WARN", message));
  },
  error(message: string) {
    console.error(format("ERROR", message));
  },
};
