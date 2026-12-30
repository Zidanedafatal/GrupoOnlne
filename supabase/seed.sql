-- Demonstração opcional, sem pagamentos reais. Não sobrescreve registros existentes.
begin;
insert into public.barcas(id,titulo,descricao,status,encerramento_em,pix)
values ('10000000-0000-4000-8000-000000000001','Frios do dia','Escolha seus frios e leite para a compra coletiva.',
 'ABERTA',now()+interval '1 day',
 '{"tipo_chave":"EMAIL","chave_pix":"pix@example.com","beneficiario":"Demonstração","whatsapp_organizador":"5511999998888"}')
on conflict do nothing;

insert into public.itens_barca(id,barca_id,nome,unidade,passo_quantidade,quantidade_base_preco,
  quantidade_disponivel,meta_quantidade,preco_normal,preco_desconto,ordem)
select ('20000000-0000-4000-8000-00000000000'||n)::uuid,'10000000-0000-4000-8000-000000000001'::uuid,
  nome,unidade,passo,passo,estoque,meta,normal,desconto,n
from (values
 (1,'Mussarela Fatiada','g',100,5000,3000,4.20,3.70),
 (2,'Presunto Cozido Fatiado','g',100,4000,2000,3.20,2.80),
 (3,'Peito de Peru','g',100,3000,1500,6.50,5.90),
 (4,'Leite Integral 1L','un',1,24,12,6.50,5.90)
) as produtos(n,nome,unidade,passo,estoque,meta,normal,desconto)
on conflict do nothing;
commit;
