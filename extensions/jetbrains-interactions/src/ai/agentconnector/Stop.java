package ai.agentconnector;

import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.project.Project;

public final class Stop extends AnAction {
    @Override public void actionPerformed(AnActionEvent event) {
        Project project = event.getProject();
        if (project != null) project.getService(Receiver.class).stop();
    }
}
