import { csi } from "../../lib/utils/bolt";

export async function resizeDocsPanel(): Promise<void> {
  if (!window.cep) {
    throw new Error(
      "Outside Illustrator, set your browser's responsive viewport to 480x720.",
    );
  }

  csi.resizeContent(480, 720);
  const deadline = Date.now() + 2000;
  while (window.innerWidth !== 480 || window.innerHeight !== 720) {
    if (Date.now() >= deadline) {
      throw new Error(
        `Illustrator kept the panel at ${window.innerWidth}x${window.innerHeight}. Undock it into a floating panel and try again.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
