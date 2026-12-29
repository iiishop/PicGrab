package com.iiishop.picgrab;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShaftWatcherPlugin.class);
        registerPlugin(ComputerPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        getOnBackPressedDispatcher().addCallback(this, new androidx.activity.OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                bridge.getWebView().evaluateJavascript(
                    "window.dispatchEvent(new Event('picgrab-back',{cancelable:true}))",
                    result -> { if (!"false".equals(result)) moveTaskToBack(true); });
            }
        });
    }
}
