# env/sandbox

Branch de ambiente: é o que o Argo CD sincroniza (AppProject `sandbox`, só aceita
commits assinados pela chave do release). Escrito SOMENTE pelo job promote do
workflow release (scripts/promote.sh). Não edite: um commit sem a assinatura do
release não sincroniza. Origem de cada versão: promotion.json.
