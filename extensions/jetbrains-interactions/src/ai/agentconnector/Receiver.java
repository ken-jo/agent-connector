package ai.agentconnector;

import com.intellij.openapi.Disposable;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.wm.WindowManager;
import java.awt.BorderLayout;
import java.awt.FlowLayout;
import java.awt.event.WindowAdapter;
import java.awt.event.WindowEvent;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import javax.swing.*;

public final class Receiver implements Disposable {
    static final String TITLE = "Agent Connector Preferences";
    private Process child;
    private JDialog dialog;
    private String activeId;

    void start(Project project, Path node, Path sdk) {
        if (child != null) {
            Messages.showInfoMessage(project, "Already listening in this project.", TITLE);
            return;
        }
        try (InputStream resource = Receiver.class.getResourceAsStream("/receiver.mjs")) {
            if (resource == null) throw new IOException();
            String helper = new String(resource.readAllBytes(), StandardCharsets.UTF_8);
            ProcessBuilder builder = new ProcessBuilder(node.toString(), "--input-type=module", "--eval", helper, sdk.toString());
            builder.directory(sdk.getParent().toFile());
            builder.redirectError(ProcessBuilder.Redirect.DISCARD);
            Map<String, String> env = builder.environment();
            env.keySet().removeIf(key -> !key.matches("(?i)HOME|USERPROFILE|SYSTEMROOT|TMPDIR|TEMP|TMP|AGENT_CONNECTOR_DATA_DIR"));
            Process process = builder.start();
            child = process;
            ApplicationManager.getApplication().executeOnPooledThread(() -> read(project, process));
        } catch (IOException error) {
            Messages.showErrorDialog(project, "Unable to start the local Node.js helper.", TITLE);
        }
    }

    private void read(Project project, Process process) {
        try (BufferedReader reader = process.inputReader(StandardCharsets.UTF_8)) {
            String line;
            while ((line = reader.readLine()) != null) {
                String[] parts = line.split("\t", -1);
                SwingUtilities.invokeLater(() -> {
                    if (child != process || project.isDisposed()) return;
                    if ("ready".equals(parts[0])) {
                        Messages.showInfoMessage(project, "Listening for public Harness Manager preferences. Stop from Tools.", TITLE);
                    } else if ("cancel".equals(parts[0]) && parts.length == 2 && parts[1].equals(activeId)) {
                        dismiss();
                    } else if ("ask".equals(parts[0]) && parts.length >= 6 && parts.length <= 54
                            && parts[1].matches("[1-9][0-9]*") && parts[2].matches("approve|confirm|select")) {
                        try { ask(project, parts); } catch (IllegalArgumentException malformed) { stop(); }
                    }
                });
            }
        } catch (IOException ignored) {
            // Errors here and early exit both leave the receiver unavailable.
        } finally {
            SwingUtilities.invokeLater(() -> {
                if (child != process) return;
                stop();
                if (!project.isDisposed()) Messages.showErrorDialog(project,
                    "Receiver stopped. Check the SDK build, Node.js version, and other active receivers.", TITLE);
            });
        }
    }

    private static String decode(String encoded) {
        return new String(Base64.getDecoder().decode(encoded), StandardCharsets.UTF_8);
    }

    private void ask(Project project, String[] parts) {
        dismiss();
        activeId = parts[1];
        JDialog box = new JDialog(WindowManager.getInstance().getFrame(project), TITLE, false);
        dialog = box;
        JPanel panel = new JPanel(new BorderLayout(8, 14));
        panel.setBorder(BorderFactory.createEmptyBorder(16, 16, 16, 16));
        JTextArea text = new JTextArea(decode(parts[3]), 4, 40);
        text.setLineWrap(true);
        text.setWrapStyleWord(true);
        text.setEditable(false);
        text.setCaretPosition(0);
        panel.add(new JLabel("Harness Manager • Public preference only • No access is granted"), BorderLayout.NORTH);
        JPanel actions = new JPanel(new FlowLayout(FlowLayout.RIGHT));
        JButton cancel = new JButton("Cancel");
        cancel.addActionListener(event -> answer(box, -1));
        actions.add(cancel);
        if ("select".equals(parts[2])) {
            String[] labels = new String[parts.length - 4];
            for (int i = 0; i < labels.length; i++) labels[i] = decode(parts[i + 4]);
            JList<String> choices = new JList<>(labels);
            choices.setSelectionMode(ListSelectionModel.SINGLE_SELECTION);
            choices.setVisibleRowCount(Math.min(6, labels.length));
            // Never render a host-supplied label as Swing HTML.
            choices.setCellRenderer((list, value, index, selected, focus) -> {
                JLabel label = new JLabel();
                label.putClientProperty("html.disable", Boolean.TRUE);
                label.setText(value);
                label.setBorder(BorderFactory.createEmptyBorder(5, 6, 5, 6));
                label.setOpaque(true);
                label.setBackground(selected ? list.getSelectionBackground() : list.getBackground());
                label.setForeground(selected ? list.getSelectionForeground() : list.getForeground());
                return label;
            });
            JPanel form = new JPanel(new BorderLayout(0, 10));
            form.add(new JScrollPane(text), BorderLayout.NORTH);
            JScrollPane listPane = new JScrollPane(choices);
            listPane.setPreferredSize(new java.awt.Dimension(420, Math.min(200, labels.length * 36 + 20)));
            form.add(listPane, BorderLayout.CENTER);
            panel.add(form, BorderLayout.CENTER);
            JButton submit = new JButton("Choose");
            submit.setEnabled(false);
            choices.addListSelectionListener(event -> submit.setEnabled(choices.getSelectedIndex() >= 0));
            submit.addActionListener(event -> answer(box, choices.getSelectedIndex()));
            actions.add(submit);
        } else {
            panel.add(new JScrollPane(text), BorderLayout.CENTER);
            for (int i = 4; i < parts.length; i++) {
                int index = i - 4;
                JButton button = new JButton();
                button.putClientProperty("html.disable", Boolean.TRUE);
                button.setText(decode(parts[i]));
                button.addActionListener(event -> answer(box, index));
                actions.add(button);
            }
        }
        panel.add(actions, BorderLayout.SOUTH);
        box.setDefaultCloseOperation(WindowConstants.DO_NOTHING_ON_CLOSE);
        box.addWindowListener(new WindowAdapter() {
            @Override public void windowClosing(WindowEvent event) { answer(box, -1); }
        });
        box.getRootPane().registerKeyboardAction(event -> answer(box, -1),
            KeyStroke.getKeyStroke("ESCAPE"), JComponent.WHEN_IN_FOCUSED_WINDOW);
        box.setContentPane(panel);
        box.pack();
        box.setLocationRelativeTo(box.getOwner());
        box.setVisible(true);
        cancel.requestFocusInWindow();
    }

    private void answer(JDialog box, int index) {
        if (box != dialog || child == null) return;
        String reply = activeId + "\t" + index + "\n";
        dismiss();
        try {
            child.getOutputStream().write(reply.getBytes(StandardCharsets.US_ASCII));
            child.getOutputStream().flush();
        } catch (IOException error) { stop(); }
    }

    private void dismiss() {
        JDialog previous = dialog;
        dialog = null;
        activeId = null;
        if (previous != null) previous.dispose();
    }

    void stop() {
        dismiss();
        Process process = child;
        child = null;
        if (process == null) return;
        try { process.getOutputStream().close(); } catch (IOException ignored) {}
        ApplicationManager.getApplication().executeOnPooledThread(() -> {
            try { if (!process.waitFor(2, TimeUnit.SECONDS)) process.destroyForcibly(); }
            catch (InterruptedException error) { process.destroyForcibly(); Thread.currentThread().interrupt(); }
        });
    }

    @Override public void dispose() {
        if (SwingUtilities.isEventDispatchThread()) stop();
        else SwingUtilities.invokeLater(this::stop);
    }
}
