import { serve } from "./server";

// stdout carries the protocol: keep stray logging off it
console.log = console.error;
console.info = console.error;
serve();
