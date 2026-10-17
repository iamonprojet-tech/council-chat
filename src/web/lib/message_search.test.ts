import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messageSearchHits } from './message_search.ts';
test('recherche : réponse bornée, texte conservé, erreurs refusées', () => {
 const hit = { conversationId: 'c', messageId: 'm', conversationTitle: 'Titre', excerpt: [{text:'<script>texte</script>',match:true}] };
 assert.equal(messageSearchHits({results:Array(20).fill(hit)}).length,8);
 assert.equal(messageSearchHits({results:[hit]})[0].excerpt[0].text,'<script>texte</script>');
 for (const value of [null,{}, {error:'refus'}, {results:[null]}, {results:[{...hit,excerpt:[{text:5}]}]}]) assert.throws(()=>messageSearchHits(value));
 assert.deepEqual(messageSearchHits({results:[]}),[]);
});
