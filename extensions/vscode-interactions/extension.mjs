import * as vscode from "vscode";
import { register } from "./register.mjs";

export function activate(context) {
  register(context, vscode);
}
