import { readFileSync } from 'node:fs';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const init=read('bootstrap.sh').replace('__PACKAGE__',read('package.json').trim());
const R={},ref=Ref=>({Ref}),tag=[{Key:'Name',Value:'you-pos-hyp-medusa-demo'}];
const add=(key,Type,Properties,DependsOn)=>{R[key]={Type:'AWS::'+Type,Properties,DependsOn}};
add('Network','EC2::VPC',{CidrBlock:'10.253.42.0/24',EnableDnsSupport:true,EnableDnsHostnames:true,Tags:tag});
add('Internet','EC2::InternetGateway',{Tags:tag});
add('Attachment','EC2::VPCGatewayAttachment',{VpcId:ref('Network'),InternetGatewayId:ref('Internet')});
add('Subnet','EC2::Subnet',{VpcId:ref('Network'),CidrBlock:'10.253.42.0/26',Tags:tag});
add('Routes','EC2::RouteTable',{VpcId:ref('Network'),Tags:tag});
add('Outbound','EC2::Route',{RouteTableId:ref('Routes'),DestinationCidrBlock:'0.0.0.0/0',GatewayId:ref('Internet')},'Attachment');
add('Association','EC2::SubnetRouteTableAssociation',{SubnetId:ref('Subnet'),RouteTableId:ref('Routes')});
add('NoInbound','EC2::SecurityGroup',{VpcId:ref('Network'),GroupDescription:'No inbound connections. Package downloads and management only.',
  SecurityGroupEgress:[80,443].map(p=>({IpProtocol:'tcp',FromPort:p,ToPort:p,CidrIp:'0.0.0.0/0'})),Tags:tag});
add('Agent','IAM::Role',{AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'sts:AssumeRole',Principal:{Service:'ec2.amazonaws.com'}}]},
  Policies:[{PolicyName:'AgentChannelsOnly',PolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:[
    'ssm:UpdateInstanceInformation','ssm:ListInstanceAssociations','ssmmessages:CreateControlChannel','ssmmessages:CreateDataChannel','ssmmessages:OpenControlChannel','ssmmessages:OpenDataChannel',
    'ec2messages:AcknowledgeMessage','ec2messages:DeleteMessage','ec2messages:FailMessage','ec2messages:GetEndpoint','ec2messages:GetMessages','ec2messages:SendReply'
  ],Resource:'*'}]}}]});
add('Profile','IAM::InstanceProfile',{Roles:[ref('Agent')]});
add('Store','EC2::Instance',{ImageId:ref('Ubuntu'),InstanceType:'t3.medium',IamInstanceProfile:ref('Profile'),
  NetworkInterfaces:[{DeviceIndex:'0',AssociatePublicIpAddress:true,SubnetId:ref('Subnet'),GroupSet:[ref('NoInbound')]}],
  BlockDeviceMappings:[{DeviceName:'/dev/sda1',Ebs:{VolumeSize:24,VolumeType:'gp3',Encrypted:true,DeleteOnTermination:true}}],
  InstanceInitiatedShutdownBehavior:'stop',CreditSpecification:{CPUCredits:'standard'},
  MetadataOptions:{HttpTokens:'required',HttpPutResponseHopLimit:1},Tags:tag,UserData:{'Fn::Base64':init}},['Association','Outbound']);
console.log(JSON.stringify({AWSTemplateFormatVersion:'2010-09-09',Description:'Private Medusa sandbox with independent PostgreSQL and no inbound traffic',
  Parameters:{Ubuntu:{Type:'AWS::SSM::Parameter::Value<AWS::EC2::Image::Id>',Default:'/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id'}},
  Resources:R,Outputs:{InstanceId:{Value:ref('Store')}}}));
