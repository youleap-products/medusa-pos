// Run on a trusted server behind the private staging HTTPS origin. The register
// never sees AWS credentials. The IAM identity only needs lambda:InvokeFunction.
import { pathToFileURL } from 'node:url';
import { createGateway } from '../server/gateway.mjs';

export function createRelay({env,client,InvokeCommand}) {
  if (env.POS_MODE !== 'sandbox' || !/^\d{12}$/.test(env.POS_AWS_ACCOUNT ?? ''))
    throw Error('STAGING_ONLY');
  const FunctionName = 'arn:aws:lambda:eu-west-1:' + env.POS_AWS_ACCOUNT + ':function:you-pos-hyp-staging';
  return createGateway({
    registers:JSON.parse(env.POS_REGISTERS_JSON ?? '[]'),branchId:env.POS_BRANCH,
    async invoke(event) {
      const result = await client.send(new InvokeCommand({
        FunctionName,InvocationType:'RequestResponse',Payload:Buffer.from(JSON.stringify(event)),
      }),{abortSignal:AbortSignal.timeout(13000)});
      if (result.StatusCode !== 200 || result.FunctionError || !result.Payload || result.Payload.length > 4096)
        throw Error('INVOKE_FAILED');
      return JSON.parse(Buffer.from(result.Payload).toString('utf8'));
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {LambdaClient,InvokeCommand} = await import('@aws-sdk/client-lambda');
    const client = new LambdaClient({region:'eu-west-1',maxAttempts:1,ignoreConfiguredEndpointUrls:true});
    const server = createRelay({env:process.env,client,InvokeCommand});
    server.once('error',()=>{console.error('Listener unavailable');process.exitCode=1;});
    server.listen(8787,'127.0.0.1',()=>console.log('Private AWS verification relay ready'));
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close(()=>client.destroy()));
  } catch {
    console.error('Check test-only relay settings and dependencies');
    process.exitCode = 1;
  }
}
