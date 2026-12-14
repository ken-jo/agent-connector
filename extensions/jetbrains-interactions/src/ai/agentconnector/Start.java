package ai.agentconnector;

import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.wm.WindowManager;
import javax.swing.JFileChooser;
import java.awt.Window;
import java.nio.file.Files;
import java.nio.file.Path;

public final class Start extends AnAction {
    @Override public void actionPerformed(AnActionEvent event) {
        Project project = event.getProject();
        if (project == null) return;
        Window owner = WindowManager.getInstance().getFrame(project);
        JFileChooser picker = new JFileChooser();
        picker.setDialogTitle("Select a trusted, built agent-connector checkout");
        picker.setFileSelectionMode(JFileChooser.DIRECTORIES_ONLY);
        if (picker.showOpenDialog(owner) != JFileChooser.APPROVE_OPTION) return;
        Path root = picker.getSelectedFile().toPath().toAbsolutePath().normalize();
        Path sdk = root.resolve("dist/sdk/index.js");
        if (!Files.isRegularFile(sdk) || !Files.isRegularFile(root.resolve("package.json"))) {
            Messages.showErrorDialog(project, "Build agent-connector first, then select its root folder.", Receiver.TITLE);
            return;
        }
        picker = new JFileChooser();
        picker.setDialogTitle("Select your trusted Node.js executable (18.17 or later)");
        if (picker.showOpenDialog(owner) != JFileChooser.APPROVE_OPTION) return;
        Path node = picker.getSelectedFile().toPath().toAbsolutePath().normalize();
        if (!node.getFileName().toString().matches("node(\\.exe)?") || !Files.isRegularFile(node) || !Files.isExecutable(node)) {
            Messages.showErrorDialog(project, "Choose the Node.js executable.", Receiver.TITLE);
            return;
        }
        String notice = "Run this local SDK and receive public preference questions here?\n"
            + "Only continue if you trust both paths. Never use this for keys or access grants.\n\n"
            + node + "\n" + sdk;
        if (Messages.showYesNoDialog(project, notice, Receiver.TITLE, Messages.getQuestionIcon()) != Messages.YES) return;
        project.getService(Receiver.class).start(project, node, sdk);
    }
}
