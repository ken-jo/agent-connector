/**
 * C# for the Windows Hello helper. The user clicks Unlock in a browser, so this
 * background process may not take the foreground, and Windows Hello does not
 * take it by itself. Node also starts the helper with SW_HIDE, which replaces
 * the first show of its owner window.
 *
 * An empty mouse event moves and clicks nothing. It makes this process the last
 * to send input, one of the documented conditions for SetForegroundWindow.
 * Moving focus never answers the prompt.
 */
export const windowsFocus = String.raw`
public static class VaultFocus {
    [StructLayout(LayoutKind.Sequential)]
    struct Mouse { public int X, Y; public uint Data, Flags, Time; public IntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct Input { public uint Type; public Mouse Mouse; }
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string type, IntPtr title);
    public static IntPtr Prompt() { return FindWindow("Credential Dialog Xaml Host", IntPtr.Zero); }
    public static bool Show(IntPtr window) { ShowWindow(window, 1); return Take(window); }
    public static bool Take(IntPtr window) {
        if (GetForegroundWindow() == window) return true;
        SendInput(1, new Input[1], Marshal.SizeOf(typeof(Input)));
        SetForegroundWindow(window);
        return GetForegroundWindow() == window;
    }
}
`;
