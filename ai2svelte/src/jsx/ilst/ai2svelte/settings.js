export let defaultSettings = {
  namespace: "g-",
  image_format: ["auto"], // Options: auto, png, png24, jpg, webp, svg
  write_image_files: true,
  responsiveness: "dynamic", // Options: fixed, dynamic
  text_responsiveness: "dynamic", // Options: fixed, dynamic
  max_width: "",
  output: "one-file", // Options: one-file, multiple-files
  project_name: "", // Defaults to the name of the AI file
  html_output_path: "ai2html-output/",
  image_output_path: "ai2html-output/",
  image_source_path: "",
  image_alt_text: "", // Generally, use alt_text instead
  image_transparent: false,
  png_number_of_colors: 256, // Number of colors in 8-bit PNG image (1-256)
  image_quality: 90,
  center_html_output: true,
  use_2x_images_if_possible: true, // Options: true, false, both (1x + 2x files; browsers pick via image-set)
  image_chunk_width: 0, // split images wider than this many output px into tiles; 0 = off
  image_chunk_height: 0, // split images taller than this many output px into tiles; 0 = off
  include_resizer_widths: true,
  include_resizer_css: true, // container-query resizing
  include_translations: true,
  inline_svg: false, // Embed background image SVG in HTML instead of loading a file
  svg_id_prefix: "", // Prefix SVG ids with a string to disambiguate from other ids on the page
  svg_embed_images: false,
  render_text_as: "html", // Options: html, image
  render_rotated_skewed_text_as: "html", // Options: html, image
  testing_mode: false, // Render text in both bg image and HTML to test HTML text placement
  show_completion_dialog_box: true,
  clickable_link: "", // Add a URL to make the entire graphic a clickable link
  priority_fetch: false, // for prioritized fetching of images above the fold
  use_lazy_loader: false, // load background images only as they near the viewport
  override_text: false, // whether to override text by default
  allow_overflow: false, // whether to allow root div overflow
  artboard_background: "none", // CSS color behind each artboard so blend modes over transparent images match Illustrator, e.g. "#ffffff"
  fit_mode: "width",
};

// settings used when no user settings are found
export let placeholderSettings = {
  image_format: ["webp"],
  responsiveness: "dynamic",
  output: "one-file",
  html_output_path: "../src/lib/ai2svelte/",
  image_output_path: "../../statics/images/graphics/",
  image_source_path: "images/graphics/",
  image_transparent: false,
  png_number_of_colors: 256,
  image_quality: 90,
  inline_svg: "true",
  max_width: null,
};
