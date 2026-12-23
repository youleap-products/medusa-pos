// Emit a complete CloudFormation document to stdout. No account secrets at build time.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const name = 'you-pos-hyp-staging';
const ref = Ref => ({Ref});
const arn = logical => ({'Fn::GetAtt':[logical,'Arn']});
const resources = {};
const secretIds = [];
const env = { TABLE:ref('Claims') };
const shapes = {
  Medusa: { environment:'staging',stagingConfirmed:'no',baseUrl:'https://argento-rms.youleap.com',
    token:'',branchId:'',salesChannelId:'',locationId:'' },
  Hyp: { environment:'sandbox',sandboxUrl:'',terminalNumber:'',username:'',password:'',
    cgUid:'',tranId:'',amountAgorot:'' },
  Rivhit: { environment:'sandbox',apiToken:'',testAccountConfirmed:'no' },
};
for (const [key,shape] of Object.entries(shapes)) {
  const logical = key + 'Secret';
  const secret = 'you-pos-hyp/staging/' + key.toLowerCase();
  resources[logical] = {
    Type:'AWS::SecretsManager::Secret',DeletionPolicy:'RetainExceptOnCreate',UpdateReplacePolicy:'Retain',
    Properties:{Name:secret,Description:'You POS HYP - test credentials only. No production access.',
      SecretString:JSON.stringify(shape)},
  };
  secretIds.push(ref(logical));
  env[key.toUpperCase()] = ref(logical);
}
resources.Claims = {
  Type:'AWS::DynamoDB::Table',DeletionPolicy:'RetainExceptOnCreate',UpdateReplacePolicy:'Retain',
  Properties:{TableName:name+'-claims',BillingMode:'PAY_PER_REQUEST',
    KeySchema:[{AttributeName:'pk',KeyType:'HASH'}],AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'}]},
};
resources.Logs = {Type:'AWS::Logs::LogGroup',Properties:{LogGroupName:'/aws/lambda/'+name,RetentionInDays:7}};
resources.Execution = {Type:'AWS::IAM::Role',Properties:{
  AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',
    Principal:{Service:'lambda.amazonaws.com'},Action:'sts:AssumeRole'}]},
  Policies:[{PolicyName:'OnlyStagingResources',PolicyDocument:{Version:'2012-10-17',Statement:[
    {Effect:'Allow',Action:['secretsmanager:GetSecretValue'],Resource:secretIds},
    {Effect:'Allow',Action:['dynamodb:GetItem','dynamodb:PutItem'],Resource:arn('Claims')},
    {Effect:'Allow',Action:['logs:CreateLogStream','logs:PutLogEvents'],Resource:arn('Logs')},
  ]}}],
}};

// CloudFormation inline Lambda uses index.js. Bundle just these local modules
// with lexical isolation and named imports, leaving the AWS SDK in the runtime.
export function bundle() {
  const modules = ['medusa','argento','hyp','rivhit','providerSecrets','awsClaims','awsHandler'];
  let code = "'use strict';\n";
  for (const file of modules) {
    let src = readFileSync(new URL('../server/'+file+'.mjs',import.meta.url),'utf8');
    const names = [...src.matchAll(/^export (?:async )?function (\w+)/gm)].map(m=>m[1]);
    src = src.replace(/^import (\{[^\n]+\}) from '\.\/(\w+)\.mjs';/gm,'const $1 = mod_$2;')
      .replace(/^export (?=(?:async )?function )/gm,'');
    if (/^(?:import|export) /m.test(src) || !names.length) throw Error('Unsupported module: '+file);
    code += 'const mod_'+file+' = (()=>{\n'+src+'\nreturn {'+names.join(',')+'};\n})();\n';
  }
  return code + `
const {SecretsManagerClient,GetSecretValueCommand} = require('@aws-sdk/client-secrets-manager');
const {DynamoDBClient,PutItemCommand,GetItemCommand} = require('@aws-sdk/client-dynamodb');
const sm = new SecretsManagerClient({maxAttempts:2});
const claims = mod_awsClaims.createClaims({table:process.env.TABLE,
  client:new DynamoDBClient({maxAttempts:1}),PutItemCommand,GetItemCommand});
async function readSecret(key) {
  if (!['MEDUSA','HYP','RIVHIT'].includes(key)) throw Error();
  const data = await sm.send(new GetSecretValueCommand({SecretId:process.env[key]}));
  const value = data.SecretString;
  if (!value || Object.values(JSON.parse(value)).some(v=>v===''))
    throw Object.assign(Error('Pending'),{code:'SECRET_PENDING'});
  return value;
}
exports.handler = mod_awsHandler.makeHandler({readSecret,claims});
`;
}
export function template() {
  const Code = {ZipFile:bundle()};
  const fn = {Type:'AWS::Lambda::Function',DependsOn:'Logs',Properties:{
    FunctionName:name,Runtime:'nodejs24.x',Architectures:['arm64'],MemorySize:256,Timeout:25,
    Handler:'index.handler',Description:'Private You POS staging checks. No charge or document issuance.',
    Role:arn('Execution'),Environment:{Variables:env},Code,
  }};
  return {AWSTemplateFormatVersion:'2010-09-09',Description:'Isolated You POS HYP staging service',
    Resources:{...resources,Gateway:fn},Outputs:{FunctionName:{Value:ref('Gateway')}}};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(template()));
