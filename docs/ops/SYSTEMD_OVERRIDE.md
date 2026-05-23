# Systemd override pour boby

Créer /etc/systemd/system/boby.service.d/eval-mode.conf avec :

    [Service]
    Environment=BOBY_EVAL_MODE=1
    Environment=BOBY_EVAL_URL=http://localhost:8787

Puis sudo systemctl daemon-reload && sudo systemctl restart boby.

BOBY_EVAL_MODE=1 active le bypass auth limité aux routes /api/eval/* et
/api/mcp/gateway/* (PR71.6 + PR74). BOBY_EVAL_URL aligne le runner sur le
port prod 8787. Sans ces vars, pipeline boby-headless cassé.
