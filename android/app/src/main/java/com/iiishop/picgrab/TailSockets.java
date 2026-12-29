package com.iiishop.picgrab;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
import java.io.IOException;
import java.net.*;
import javax.net.SocketFactory;

/** Only permit SMBJ's direct TCP transport to the selected IPv4 peer on the active VPN. */
final class TailSockets extends SocketFactory {
    private final InetAddress local;
    private final InetAddress peer;

    private TailSockets(InetAddress local, InetAddress peer) {
        this.local = local;
        this.peer = peer;
    }

    static TailSockets forPeer(Context context, String host) throws IOException {
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        Network network = manager.getActiveNetwork();
        NetworkCapabilities caps = manager.getNetworkCapabilities(network);
        LinkProperties links = manager.getLinkProperties(network);
        InetAddress peer = InetAddress.getByName(host);
        if (caps != null && links != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
            for (RouteInfo route : links.getRoutes()) {
                if (!route.matches(peer) || route.isDefaultRoute()) continue;
                for (LinkAddress ip : links.getLinkAddresses()) {
                    if (SmbComputer.tailAddress(ip.getAddress().getHostAddress()) && !ip.getAddress().equals(peer))
                        return new TailSockets(ip.getAddress(), peer);
                }
            }
        }
        throw new IOException("未找到电脑的 Tailscale VPN 路由，请切回 Tailscale");
    }

    @Override public Socket createSocket(String host, int port) throws IOException {
        if (!peer.getHostAddress().equals(host) || port != 445) throw new IOException("不允许重定向共享连接");
        Socket socket = new Socket(Proxy.NO_PROXY);
        try {
            socket.bind(new InetSocketAddress(local, 0));
            socket.connect(new InetSocketAddress(peer, port), 8000);
            return socket;
        } catch (IOException | RuntimeException e) {
            socket.close();
            throw e;
        }
    }

    @Override public Socket createSocket(InetAddress h, int p) throws IOException { throw new IOException(); }
    @Override public Socket createSocket(String h, int p, InetAddress a, int b) throws IOException { throw new IOException(); }
    @Override public Socket createSocket(InetAddress h, int p, InetAddress a, int b) throws IOException { throw new IOException(); }
}
